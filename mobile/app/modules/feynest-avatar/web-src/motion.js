/** Critically damped spring, integrated exactly, so frame rate doesn't change its path.
 * Position AND speed carry over when the target moves: interrupting a blend can't snap it.
 * It is linear, so values that share `omega` and whose targets sum to 1 keep summing to 1. */
export function spring(s,target,omega,dt){const d=s.x-target,j=s.v+omega*d,e=Math.exp(-omega*dt);s.x=target+(d+j*dt)*e;s.v=(s.v-omega*j*dt)*e;return s.x;}
export const still=(x=0)=>({x,v:0});
/** Slow drift in about -1…1. The periods share no common multiple, so it never visibly repeats. */
export function drift(t,seed){return .5*Math.sin(t*.61+seed*2.3)+.3*Math.sin(t*1.07+seed*5.1)+.2*Math.sin(t*1.79+seed*7.7);}
/** Lower of two heights with a rounded corner `k` wide: support passes between feet without a kink. */
export function softMin(a,b,k){const h=Math.max(k-Math.abs(a-b),0)/k;return Math.min(a,b)-h*h*k*.25;}
