// Some Cinemeta routes redirect between catalog services. Do not follow a
// redirect off the HTTPS provider domain or attach credentials to any hop.
export async function publicMetadata(location, options={}) {
  let dest=new URL(location);
  for(let i=0;i<3;i++){
    if(dest.protocol!=='https:' || dest.port || !dest.hostname.endsWith('.strem.io') || dest.username || dest.password) return null;
    const r=await fetch(dest.href,{signal:options.signal,redirect:'manual'});
    if (r.ok) return await r.json();
    if (![301,302,303,307,308].includes(r.status)) return null;
    const moved=r.headers.get('Location');
    if(!moved)return null;
    await r.body?.cancel();
    dest=new URL(moved,dest);
  }
  return null;
}
