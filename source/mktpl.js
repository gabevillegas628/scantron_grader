const O=require('./src/core.js'),{load}=require('./lib.js'),fs=require('fs');const [g,w,h]=load('key.raw');
const ink=O._.toInk(g,w,h),S=O._.sampler(ink,w,h);let t=null;const off=[0,0,0,0,0],N=180;
for(let it=0;it<6;it++){const s=O.analyze(g,w,h)[0];console.log('q',s.quality,s.ticks,s.blocks);
 const M=O._.mapper(s.loc),tpl=[],base=[];
 for(let c=0;c<5;c++){const ps=[];for(let v=1;v<=50;v++)if(s.score[v][c]<0.05)ps.push(Float32Array.from(O._.patch(S,M,O.COL_U[c],v+off[c],new Float32Array(N))));
  console.log(c,ps.length);tpl.push(Array.from({length:N},(_,i)=>{const a=ps.map(p=>p[i]).sort((x,y)=>x-y);return Math.round(a[a.length>>1])}));}
 tpl.forEach((p,c)=>{let a=0,b=0;p.forEach((x,i)=>{const e=x<40?0:x;a+=e;b+=e*((Math.floor(i/18)+.5)/12-5/12)});off[c]=it<4?b/a:0;});console.log('off',off.map(x=>x.toFixed(3)));
 t={tpl,base:s.base.map(x=>+x.toFixed(4))};O.setTemplate(t)}
fs.writeFileSync('src/template.json',JSON.stringify(t));
const s=O.analyze(g,w,h)[0];console.log(s.rows.map((r,i)=>i+1+r.marks+(r.flag&&r.flag!='multi'?'('+r.flag+')':'')).join(' '),'key',s.keyMark);
const all=[];s.score.slice(1).forEach((r,i)=>r.forEach((x,c)=>all.push([x,i+1,'ABCDE'[c],s.rows[i].marks.includes('ABCDE'[c])])));
all.sort((a,b)=>b[0]-a[0]);console.log('weakest marks',all.filter(a=>a[3]).slice(-5).join(' | '));console.log('strongest blanks',all.filter(a=>!a[3]).slice(0,5).join(' | '),s.base);
fs.writeFileSync('rect.pgm',Buffer.concat([Buffer.from(`P5 ${s.rect.w} ${s.rect.h} 255\n`),Buffer.from(s.rect.data)]));
