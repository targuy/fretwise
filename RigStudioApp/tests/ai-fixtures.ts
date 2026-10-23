/** Explanations for synthetic provider fixtures; not claims about actual sound quality. */
export function withDecisions<T>(candidate:T):T {
  if(!candidate||typeof candidate!=='object'||!Array.isArray((candidate as {blocks?:unknown}).blocks))return candidate;
  const value=candidate as T&{blocks:unknown[];blockDecisions?:unknown};
  if(value.blockDecisions!==undefined)return candidate;
  return {...value,blockDecisions:value.blocks.map((_block,blockIndex)=>({blockIndex,
    reason:'Synthetic fixture: this block implements the requested test signal chain.',alternatives:[],
    noAlternativeReason:'Synthetic fixture exercises this exact chain; alternatives are checked in dedicated tests.'}))};
}
