-- Read-only billing-cycle regression. Every returned passed value must be true.
WITH scenarios(name,new_count,has_full,partial,failed,expected_count,expected_blocked) AS (
 VALUES ('old_five_unpaid',0,false,false,false,5,true),('full_payment',0,true,false,false,0,false),
 ('first_new_check',1,true,false,false,1,false),('partial_after_full',1,true,true,false,1,false),
 ('failed_after_full',1,true,false,true,1,false),('four_new_checks',4,true,false,false,4,false),
 ('five_new_checks',5,true,false,false,5,true)
), charges AS (
 SELECT s.name AS user_id,'2026-11-05'::timestamptz AS charged_at,'unpaid'::text AS status,
 2000 AS amount_ngn,CASE WHEN s.has_full THEN 2000 ELSE 0 END AS paid_amount_ngn
 FROM scenarios s CROSS JOIN generate_series(1,5)
 UNION ALL SELECT s.name,'2026-11-11'::timestamptz,'unpaid',2000,
 CASE WHEN s.partial AND n=1 THEN 1000 ELSE 0 END
 FROM scenarios s CROSS JOIN LATERAL generate_series(1,s.new_count)n
), settlements AS (
 SELECT name AS user_id,'confirmed'::text AS status,'2026-11-10'::timestamptz AS confirmed_at,
 10000 AS allocated_amount_ngn FROM scenarios WHERE has_full
 UNION ALL SELECT name,CASE WHEN failed THEN 'failed' ELSE 'confirmed' END,
 '2026-11-12'::timestamptz,CASE WHEN failed THEN 0 ELSE 1000 END
 FROM scenarios WHERE partial OR failed
), boundaries AS (
 SELECT s.*,coalesce((SELECT max(p.confirmed_at) FROM settlements p
 WHERE p.user_id=s.name AND p.status='confirmed' AND p.confirmed_at IS NOT NULL
 AND p.allocated_amount_ngn>0 AND NOT EXISTS (
  SELECT 1 FROM charges c WHERE c.user_id=s.name AND c.status<>'void'
  AND c.charged_at<=p.confirmed_at AND c.amount_ngn>coalesce(c.paid_amount_ngn,0)
 )), '2026-11-01'::timestamptz) AS start_at FROM scenarios s
), results AS (
 SELECT b.*,(SELECT count(*) FROM charges c WHERE c.user_id=b.name
 AND c.status<>'void' AND c.charged_at>=b.start_at) AS charge_count FROM boundaries b
)
SELECT name,charge_count,charge_count>=5 AS blocked,
 charge_count=expected_count AND (charge_count>=5)=expected_blocked AS passed
FROM results ORDER BY name;
