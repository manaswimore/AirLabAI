'use strict';
(function(root){
function safeProduct(factors){
 if(factors.some(value=>value===0))return 0;
 const sorted=factors.slice().sort((a,b)=>Math.abs(a)-Math.abs(b));
 const paired=[];
 let low=0,high=sorted.length-1;
 while(low<high)paired.push(sorted[low++]*sorted[high--]);
 if(low===high)paired.push(sorted[low]);
 return paired.reduce((product,value)=>product*value,1);
}
function calculateIndoorPM25(input){
 if(!input||typeof input!=='object')throw new TypeError('Simulation inputs are required.');
 const {C0,Co,V,lambda,P,k,CADR,source,t}=input,values=[C0,Co,V,lambda,P,k,CADR,source,t];
 if(values.some(v=>!Number.isFinite(v)))throw new RangeError('All simulator inputs must be finite numbers.');
 if(C0<0||Co<0||V<=0||lambda<0||P<0||P>1||k<0||CADR<0||source<0||t<0)throw new RangeError('Simulator inputs are outside their valid ranges.');
 if(t>87600)throw new RangeError('Simulation duration must be 87,600 hours (10 years) or less.');
 const inverseVolume=1/V;
 if(!Number.isFinite(inverseVolume))throw new RangeError('Room volume is too small for the supported numeric range.');
 const indoor=safeProduct([source,inverseVolume]),filter=safeProduct([CADR,inverseVolume]);
 const noRemoval=lambda===0&&k===0&&CADR===0;
 const equilibrium=noRemoval?(source===0?'non-unique':'none'):'unique';
 let K=0,steadyState=null,at;
 if(noRemoval){
  at=time=>C0+safeProduct([source,inverseVolume,time]);
 }else{
  // Preserve exact ratios in the common single-removal cases. Dividing CADR
  // or source by a huge room volume first can underflow even when their ratio
  // and the resulting equilibrium are perfectly representable.
  if(lambda===0&&k===0&&CADR>0){
   steadyState=source/CADR;
   K=filter;
  }else if(lambda===0&&CADR===0&&k>0){
   steadyState=safeProduct([source,inverseVolume,1/k]);
   K=k;
  }else if(k===0&&CADR===0&&lambda>0){
   steadyState=safeProduct([P,Co])+safeProduct([source,inverseVolume,1/lambda]);
   K=lambda;
  }else{
   const scale=Math.max(lambda,k,filter,indoor);
   if(!(scale>0))throw new RangeError('The removal rate is below the supported numeric resolution.');
   const den=lambda/scale+k/scale+filter/scale;
   K=scale*den;
   if(!Number.isFinite(K)||K<=0)throw new RangeError('Combined removal rate is outside the supported numeric range.');
   const scaledOutdoor=safeProduct([lambda,P,Co,1/scale]);
   const scaledIndoor=safeProduct([source,inverseVolume,1/scale]);
   steadyState=(scaledOutdoor+scaledIndoor)/den;
  }
  if(!Number.isFinite(steadyState)||steadyState<0)throw new RangeError('The calculated steady state is outside the supported numeric range.');
  at=time=>{
   const exponent=(lambda===0&&k===0&&CADR>0)
    ? safeProduct([CADR,inverseVolume,time])
    : safeProduct([K,time]);
   const delta=C0-steadyState;
   if(exponent>700){
    const logMagnitude=Math.log(Math.abs(delta))-exponent;
    const decayed=delta===0||logMagnitude< -745?0:Math.sign(delta)*Math.exp(logMagnitude);
    return steadyState+decayed;
   }
   if(exponent>36)return steadyState+delta*Math.exp(-exponent);
   const fraction=-Math.expm1(-exponent);
   return C0+(steadyState-C0)*fraction;
  };
 }
 const concentration=at(t);
 if(!Number.isFinite(concentration)||concentration<0)throw new RangeError('The calculated concentration is outside the supported numeric range.');
 const t90SteadyStateMinutes=noRemoval?null:(K>0?Math.log(10)/K*60:Infinity);
 let t90AbsoluteMinutes=null;
 if(!noRemoval&&C0>0&&K>0){
  const steadyRatio=steadyState/C0;
  const threshold=0.1;
  // Treat values within floating-point noise of the asymptotic threshold as
  // equal: a first-order curve never reaches its equilibrium at finite time.
  if(steadyRatio<threshold-8*Number.EPSILON&&steadyRatio<1){
   const ratio=(threshold-steadyRatio)/(1-steadyRatio);
   if(ratio>0)t90AbsoluteMinutes=K>0?-Math.log(ratio)/K*60:Infinity;
  }
 }
 const timeSeries=Array.from({length:25},(_,i)=>{
  const time=i===24?t:t*(i/24),value=at(time);
  if(!Number.isFinite(time)||!Number.isFinite(value)||value<0)throw new RangeError('The time series exceeds the supported numeric range.');
  return {time,concentration:value};
 });
 const A=noRemoval?safeProduct([source,inverseVolume]):safeProduct([steadyState,K]);
 return {A,K,steadyState,equilibrium,concentration,timeSeries,t90SteadyStateMinutes,t90AbsoluteMinutes};
}
root.AirLabSimulation=Object.freeze({calculateIndoorPM25});
}(typeof globalThis!=='undefined'?globalThis:window));
