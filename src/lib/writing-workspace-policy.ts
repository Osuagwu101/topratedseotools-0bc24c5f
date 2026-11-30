export const WRITING_WORKSPACE_DEFAULT_DEVICES=2;
export const WRITING_WORKSPACE_DEFAULT_PROCESSING_LIMIT=25;
export const WRITING_WORKSPACE_SUSPENDED="Your private draft workspace is suspended. Please contact Admin to reset its devices or access.";
export type PrivateDraft={id:string;title:string;body:string;revision:number;created_at:string;updated_at:string};
export function safeDraftFilename(title:string){return(title.replace(/[\\/:*?"<>|\u0000-\u001f]/g," ").trim().slice(0,100)||"Draft")+".txt";}
