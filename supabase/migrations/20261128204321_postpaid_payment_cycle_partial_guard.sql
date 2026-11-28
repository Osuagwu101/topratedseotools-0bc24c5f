-- Keep payments, charge amounts, invoices and histories unchanged.
-- Correct both the upload restriction and automatic invoice cycle boundary.

CREATE OR REPLACE FUNCTION public.turnitin_postpaid_maybe_create_cycle_invoice(_user_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE s public.turnitin_postpaid_billing_settings%rowtype;
 _last_settlement_at timestamptz;
 _start timestamptz; _line_start timestamptz; _older_unpaid_start timestamptz; _boundary timestamptz; _end timestamptz;
 _total_count bigint := 0; _total_outstanding numeric := 0;
 _eligible_count integer := 0; _eligible_total numeric(14,2) := 0;
 _files_due boolean := false; _month_due boolean := false; _reason text;
 _existing uuid; _id uuid; _due_at timestamptz;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('trst_invoice:'||_user_id::text,0));
 SELECT * INTO s FROM public.turnitin_postpaid_billing_settings WHERE user_id=_user_id FOR UPDATE;
 IF NOT FOUND OR NOT s.restriction_enabled THEN RETURN NULL; END IF;
 _start:=coalesce(s.restriction_started_at,s.policy_effective_at,now());
 SELECT min(c.charged_at) INTO _older_unpaid_start FROM public.turnitin_postpaid_charges c
 WHERE c.user_id=_user_id AND c.status<>'void' AND c.amount_ngn>coalesce(c.paid_amount_ngn,0) AND c.charged_at<_start;
 IF _older_unpaid_start IS NOT NULL THEN _start:=_older_unpaid_start; END IF;
 -- Lines may still pick up any older charge that was never invoiced; the trigger counts only the new cycle.
 _line_start:=_start;
 IF s.cycle_reset_at IS NOT NULL THEN _start:=greatest(_start,s.cycle_reset_at); END IF;
 -- A verified payment that cleared all earlier charges starts the next cycle
 -- immediately, even if nobody loaded the balance while it was exactly zero.
 SELECT max(p.confirmed_at) INTO _last_settlement_at
 FROM public.turnitin_postpaid_settlements p
 WHERE p.user_id=_user_id AND p.status='confirmed'
   AND p.confirmed_at IS NOT NULL AND p.allocated_amount_ngn>0
   AND NOT EXISTS (
     SELECT 1 FROM public.turnitin_postpaid_charges c
     WHERE c.user_id=_user_id AND c.status<>'void'
       AND c.charged_at<=p.confirmed_at
       AND c.amount_ngn>coalesce(c.paid_amount_ngn,0)
   );
 IF _last_settlement_at IS NOT NULL THEN
   _start:=greatest(_start,_last_settlement_at);
 END IF;

 _boundary:=date_trunc('month',timezone('Africa/Lagos',now())) AT TIME ZONE 'Africa/Lagos';
 SELECT count(*),coalesce(sum(greatest(c.amount_ngn-coalesce(c.paid_amount_ngn,0),0)),0)
 INTO _total_count,_total_outstanding FROM public.turnitin_postpaid_charges c
 WHERE c.user_id=_user_id AND c.status <> 'void' AND c.charged_at>=_start;
 IF _total_count=0 OR _total_outstanding<=0 THEN RETURN NULL; END IF;
 _files_due:=s.trigger_mode IN ('files','hybrid') AND _total_count>=coalesce(s.file_threshold,2147483647);
 _month_due:=s.trigger_mode IN ('monthly','hybrid') AND _start<_boundary
    AND EXISTS (SELECT 1 FROM public.turnitin_postpaid_charges c
      WHERE c.user_id=_user_id AND c.status <> 'void' AND c.charged_at>=_start AND c.charged_at<_boundary
      AND c.amount_ngn>coalesce(c.paid_amount_ngn,0));
 IF NOT (_files_due OR _month_due) THEN RETURN NULL; END IF;
 _reason:=CASE WHEN _files_due THEN 'file_threshold' ELSE 'monthly_period_end' END;
 _end:=CASE WHEN _reason='file_threshold' THEN now() ELSE _boundary END;
 SELECT n.id INTO _existing FROM public.turnitin_postpaid_cycle_invoices n
 WHERE n.user_id=_user_id AND n.cycle_started_at=_start AND n.trigger_reason=_reason
 ORDER BY n.issued_at DESC LIMIT 1;
 SELECT count(*),coalesce(sum(c.amount_ngn),0)
 INTO _eligible_count,_eligible_total FROM public.turnitin_postpaid_charges c
 WHERE c.user_id=_user_id AND c.status <> 'void' AND c.charged_at>=_line_start AND c.charged_at<=_end
 AND NOT EXISTS(SELECT 1 FROM public.turnitin_postpaid_invoice_lines l WHERE l.charge_id=c.id)
 AND NOT EXISTS(SELECT 1 FROM public.turnitin_postpaid_cycle_invoice_lines l WHERE l.charge_id=c.id);
 IF _eligible_count=0 THEN RETURN _existing; END IF;
 IF s.restriction_override AND _reason='file_threshold' AND _existing IS NOT NULL
    AND _eligible_count<coalesce(s.file_threshold,2147483647) THEN RETURN _existing; END IF;
 _id:=gen_random_uuid();
 _due_at:=CASE WHEN s.due_days IS NULL THEN NULL
        WHEN _reason='monthly_period_end' THEN _boundary + make_interval(days=>s.due_days)
        ELSE now()+make_interval(days=>s.due_days) END;
 INSERT INTO public.turnitin_postpaid_cycle_invoices
 (id,invoice_ref,user_id,trigger_mode,trigger_reason,cycle_started_at,due_at,file_count,amount_due_ngn)
 VALUES(_id,'TPCI-'||upper(replace(_id::text,'-','')),_user_id,s.trigger_mode,_reason,_start,_due_at,_eligible_count,_eligible_total);
 INSERT INTO public.turnitin_postpaid_cycle_invoice_lines
 (invoice_id,charge_id,job_id,rate_ngn_at_use,amount_ngn,used_at)
 SELECT _id,c.id,c.job_id,c.rate_ngn,c.amount_ngn,c.charged_at
 FROM public.turnitin_postpaid_charges c
 WHERE c.user_id=_user_id AND c.status<>'void' AND c.charged_at>=_line_start AND c.charged_at<=_end
 AND NOT EXISTS(SELECT 1 FROM public.turnitin_postpaid_invoice_lines l WHERE l.charge_id=c.id)
 AND NOT EXISTS(SELECT 1 FROM public.turnitin_postpaid_cycle_invoice_lines l WHERE l.charge_id=c.id);
 RETURN _id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.turnitin_postpaid_policy_status(_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE s public.turnitin_postpaid_billing_settings%rowtype;
 _last_settlement_at timestamptz;
 _start timestamptz; _older_unpaid_start timestamptz; _invoice_anchor timestamptz; _count bigint := 0; _pending bigint := 0; _outstanding numeric := 0;
 _month_due boolean := false; _files_due boolean := false; _due boolean := false; _blocked boolean := false;
 _auto_reset boolean := false; _last text; _reason text;
BEGIN
 SELECT * INTO s FROM public.turnitin_postpaid_billing_settings WHERE user_id=_user_id FOR UPDATE;
 IF NOT FOUND OR NOT coalesce(s.restriction_enabled,false) THEN
  RETURN jsonb_build_object('enforced',false,'blocked',false,'trigger_mode','monthly',
    'charge_count',0,'pending_count',0,'outstanding_ngn',0,'triggered',false,'manual_override',false);
 END IF;
 _start:=coalesce(s.restriction_started_at,s.policy_effective_at,now());
 SELECT min(c.charged_at) INTO _older_unpaid_start
 FROM public.turnitin_postpaid_charges c
 WHERE c.user_id=_user_id AND c.status<>'void'
   AND c.amount_ngn>coalesce(c.paid_amount_ngn,0)
   AND c.charged_at<_start;
 IF _older_unpaid_start IS NOT NULL THEN _start:=_older_unpaid_start; END IF;
 SELECT min(i.cycle_started_at) INTO _invoice_anchor
 FROM public.turnitin_postpaid_cycle_invoices i
 WHERE i.user_id=_user_id
   AND EXISTS (
     SELECT 1 FROM public.turnitin_postpaid_cycle_invoice_lines l
     JOIN public.turnitin_postpaid_charges c ON c.id=l.charge_id
     WHERE l.invoice_id=i.id AND c.status<>'void'
       AND c.amount_ngn>coalesce(c.paid_amount_ngn,0)
   );
 IF _invoice_anchor IS NOT NULL THEN _start:=least(_start,_invoice_anchor); END IF;
 IF s.cycle_reset_at IS NOT NULL THEN _start:=greatest(_start,s.cycle_reset_at); END IF;
 -- A verified payment that cleared all earlier charges starts the next cycle
 -- immediately, even if nobody loaded the balance while it was exactly zero.
 SELECT max(p.confirmed_at) INTO _last_settlement_at
 FROM public.turnitin_postpaid_settlements p
 WHERE p.user_id=_user_id AND p.status='confirmed'
   AND p.confirmed_at IS NOT NULL AND p.allocated_amount_ngn>0
   AND NOT EXISTS (
     SELECT 1 FROM public.turnitin_postpaid_charges c
     WHERE c.user_id=_user_id AND c.status<>'void'
       AND c.charged_at<=p.confirmed_at
       AND c.amount_ngn>coalesce(c.paid_amount_ngn,0)
   );
 IF _last_settlement_at IS NOT NULL THEN
   _start:=greatest(_start,_last_settlement_at);
 END IF;

 SELECT count(*) INTO _count
 FROM public.turnitin_postpaid_charges c
 WHERE c.user_id=_user_id AND c.status<>'void' AND c.charged_at>=_start;
 SELECT coalesce(sum(greatest(c.amount_ngn-coalesce(c.paid_amount_ngn,0),0)),0)
 INTO _outstanding
 FROM public.turnitin_postpaid_charges c
 WHERE c.user_id=_user_id AND c.status<>'void';
 SELECT count(*) INTO _pending FROM public.turnitin_jobs j
 WHERE j.user_id=_user_id AND j.billing_mode='postpaid' AND j.created_at>=_start
 AND j.status IN ('uploading','processing','queued')
 AND (j.status<>'uploading' OR j.created_at>=now()-interval '24 hours')
 AND NOT EXISTS (SELECT 1 FROM public.turnitin_postpaid_charges c
   WHERE c.job_id=j.id AND c.status<>'void');
 _month_due:=s.trigger_mode IN ('monthly','hybrid')
   AND date_trunc('month',timezone('Africa/Lagos',_start)) <
       date_trunc('month',timezone('Africa/Lagos',now()))
   AND _count>0;
 _files_due:=s.trigger_mode IN ('files','hybrid')
   AND _count>=coalesce(s.file_threshold,2147483647);
 _due:=_month_due OR _files_due;
 IF _due AND _outstanding<=0 AND _pending=0 THEN
  UPDATE public.turnitin_postpaid_billing_settings
   SET restriction_started_at=now(),restriction_override=false,
       restriction_override_at=null,restriction_override_by=null
   WHERE user_id=_user_id;
  _count:=0;_month_due:=false;_files_due:=false;_due:=false;_start:=now();_auto_reset:=true;
 END IF;
 _blocked:=_due AND _outstanding>0 AND NOT s.restriction_override;
 _reason:=CASE WHEN _blocked AND _files_due THEN 'file_threshold'
      WHEN _blocked AND _month_due THEN 'monthly_period_end' ELSE null END;

 -- Restriction log: record only transitions (the settings row lock above serialises this per customer).
 BEGIN
  SELECT e.kind INTO _last FROM public.turnitin_postpaid_restriction_events e
   WHERE e.user_id=_user_id AND e.kind IN ('restricted','lifted')
   ORDER BY e.created_at DESC, e.id DESC LIMIT 1;
  IF _blocked AND coalesce(_last,'lifted')<>'restricted' THEN
   INSERT INTO public.turnitin_postpaid_restriction_events
    (user_id,kind,reason,effective_at,charge_count,file_threshold,outstanding_ngn)
   VALUES(_user_id,'restricted',_reason,
    CASE WHEN _reason='monthly_period_end'
      THEN date_trunc('month',timezone('Africa/Lagos',now())) AT TIME ZONE 'Africa/Lagos' ELSE clock_timestamp() END,
    _count,s.file_threshold,_outstanding);
  ELSIF NOT _blocked AND _last='restricted' THEN
   INSERT INTO public.turnitin_postpaid_restriction_events
    (user_id,kind,reason,charge_count,file_threshold,outstanding_ngn)
   VALUES(_user_id,'lifted',
    CASE WHEN _auto_reset THEN 'full_settlement' WHEN s.restriction_override THEN 'admin_override' ELSE 'cleared' END,
    _count,s.file_threshold,_outstanding);
  END IF;
 EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Postpaid restriction log failed for %: %',_user_id,SQLERRM;
 END;

 RETURN jsonb_build_object('enforced',true,'blocked',_blocked,'trigger_mode',s.trigger_mode,
  'charge_count',_count,'pending_count',_pending,'outstanding_ngn',_outstanding,
  'file_threshold',s.file_threshold,'triggered',_due,'manual_override',s.restriction_override,
  'period_started_at',_start,
  'cycle_reset_at',s.cycle_reset_at,'cycle_reset_kind',s.cycle_reset_kind,'cycle_reset_note',s.cycle_reset_note,
  'reason',_reason);
END;
$function$;
