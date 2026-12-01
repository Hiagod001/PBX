function overflowId(queue) {return `overflow-${queue.id}`;}
function overflowQueue(queue, config) {
  if(queue.fallbackType!=='queues' || !Array.isArray(queue.overflowQueues) || !queue.overflowQueues.length)return null;
  const targets=config.queues.filter(q=>queue.overflowQueues.includes(q.id) && q.id!==queue.id);
  return {id:overflowId(queue),name:`Transbordo de ${queue.name}`,strategy:'ringall',timeout:queue.timeout||20,
    maxWait:queue.overflowMaxWait||300,members:[...new Set(targets.flatMap(q=>q.members||[]))],owner:queue.id};
}
function allQueues(config) {return [...config.queues,...config.queues.map(q=>overflowQueue(q,config)).filter(Boolean)];}
module.exports={overflowId,overflowQueue,allQueues};
