export async function withTimeout<T>(promise:Promise<T>,label:string,ms=20000):Promise<T> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    return await Promise.race([promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error(label+'超时，请检查 Figma 连接后重试')),ms);})]);
  }finally{if(timer)clearTimeout(timer);}
}
