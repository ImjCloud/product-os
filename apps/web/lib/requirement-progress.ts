export function requirementProgress(tasks: readonly { requirementId?: string | null; visibility?: string; status: string }[]) {
 const result = new Map<string, {total:number;done:number}>();
 for(const task of tasks){
  if(!task.requirementId||task.visibility!=='SHARED')continue;
  const progress=result.get(task.requirementId)??{total:0,done:0};
  progress.total++;
  if(task.status==='DONE')progress.done++;
  result.set(task.requirementId,progress);
 }
 return result;
}
