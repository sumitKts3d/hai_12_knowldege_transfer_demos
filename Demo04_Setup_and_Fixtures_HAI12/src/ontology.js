// Ontology Connector for Demo 02, ported from the ontology demo v3 (index.html), with no change to its logic.
// HAI 1.2 gives the regions of a part and geometric facts per region (server: /api/facts). This module
//   1. derives neutral shape classes and numbers from those facts (derive),
//   2. tags regions with the concepts of a vocabulary library (connect: the Ontology Connector, geometry side),
//   3. maps rulebook clauses to concept + measure + limit (validate; the saved "LLM" answers of the rulebooks),
//   4. runs the checks (runChecks: the application).
// The engine works on module state (one part at a time): use(model, lib) selects the part and the vocabulary.
const fmt = (v, d = 2) => v == null || isNaN(v) ? '\u2013' : (Math.round(v * 10 ** d) / 10 ** d).toString();
const PAL2 = ['#1c7ed6','#f08c00','#12b886','#7048e8','#2f9e44','#0c8599','#e8590c','#862e9c','#66a80f','#495057','#3b5bdb','#a61e4d'];
let REG = null, RMAP = {}, PART = {}, CON_COL = {};
const S = { lib: null, rb: null, rmap: null, use: {}, inputs: {}, connected: false, ont: true };

const S_FLAT='Flat',S_FLATM='Flat · several faces',S_CCF='Cylinder · concave · full turn',S_CCP='Cylinder · concave · partial',
 S_CVF='Cylinder · convex · full turn',S_CVP='Cylinder · convex · partial',S_STEP='Cylinders · stepped',S_CONE='Cone + cylinder',
 S_FC='Flat + cylinder faces',S_MANY='Many small faces',S_OTH='Free-form / other';
const v3sub=(a,b)=>a.map((x,i)=>x-b[i]),v3dot=(a,b)=>a.reduce((q,x,i)=>q+x*b[i],0);
const amax=a=>a.map(Math.abs).indexOf(Math.max(...a.map(Math.abs)));
/* A label built only from the metadata HAI returns for the region: surface kinds, face count, fitted radius, concave/convex. */
const KIND_LBL={plane:'Planar',cylinder:'Cylindrical',cone:'Conical',sphere:'Spherical',torus:'Toroidal',freeform:'Free-form'};
function haiName(r){
  const f=r.facts,k=f.surface_kinds||{},kinds=Object.keys(k),n=f.face_count,surf=f.surfaces||[];
  const kind=kinds.map(x=>(KIND_LBL[x]||x)+(kinds.length>1?' ×'+k[x]:'')).join(' + ');
  const parts=[kind,n+(n===1?' face':' faces')];
  const rad=[...new Set(surf.filter(s=>s.radius).map(s=>fmt(s.radius,2)))];
  if(rad.length)parts.push((rad.length>1?'radii ':'radius ')+rad.join(', '));
  const cur=surf.filter(s=>s.kind==='cylinder'||s.kind==='cone');
  if(cur.length){const c=cur.filter(s=>s.concave).length;parts.push(c===cur.length?'concave':c===0?'convex':'concave + convex')}
  return parts.join(' · ');
}
function shapeOf(r){
  const f=r.facts,k=f.surface_kinds,kinds=Object.keys(k),n=f.face_count,surf=f.surfaces||[];
  const cyl=surf.filter(s=>s.kind==='cylinder');
  if(kinds.length===1&&k.plane){
    if(n===1)return S_FLAT;
    const ax=surf[0].axis;return surf.every(s=>Math.abs(v3dot(s.axis,ax))>.999)?S_FLAT:S_FLATM}
  if(kinds.length===1&&k.cylinder){
    const rs=cyl.map(s=>s.radius);if(Math.max(...rs)/Math.min(...rs)>1.01)return S_STEP;
    const ext=f.extent_along_axis,full=ext?f.area/(2*Math.PI*rs[0]*ext):0;
    const concave=cyl.filter(s=>s.concave).length>cyl.length/2;
    return (concave?'Cylinder · concave · ':'Cylinder · convex · ')+(full>.8?'full turn':'partial')}
  if(k.cone&&k.cylinder)return S_CONE;
  if(n>=13)return S_MANY;
  if(k.cylinder&&k.plane&&kinds.length===2)return S_FC;
  return S_OTH;
}
function fitCircle(P){            // algebraic least squares in 2D; returns {R,res} or null
  if(P.length<3)return null;let sxx=0,sxy=0,sx=0,syy=0,sy=0,n=P.length,b1=0,b2=0,b3=0;
  for(const [x,y] of P){const z=x*x+y*y;sxx+=x*x;sxy+=x*y;sx+=x;syy+=y*y;sy+=y;b1+=x*z;b2+=y*z;b3+=z}
  const M=[[sxx,sxy,sx,b1],[sxy,syy,sy,b2],[sx,sy,n,b3]];
  for(let i=0;i<3;i++){let p=i;for(let j=i+1;j<3;j++)if(Math.abs(M[j][i])>Math.abs(M[p][i]))p=j;[M[i],M[p]]=[M[p],M[i]];
    if(Math.abs(M[i][i])<1e-9)return null;for(let j=i+1;j<3;j++){const q=M[j][i]/M[i][i];for(let k=i;k<4;k++)M[j][k]-=q*M[i][k]}}
  const c=[0,0,0];for(let i=2;i>=0;i--){let t=M[i][3];for(let k=i+1;k<3;k++)t-=M[i][k]*c[k];c[i]=t/M[i][i]}
  const cx=c[0]/2,cy=c[1]/2,R2=c[2]+cx*cx+cy*cy;if(!(R2>0))return null;const R=Math.sqrt(R2);
  const res=Math.max(...P.map(([x,y])=>Math.abs(Math.hypot(x-cx,y-cy)-R)));return {R,res,cx,cy}
}
function derive(){
  const R=REG.regions,part=REG.parts[0];
  const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  R.forEach(r=>{const b=r.facts.bbox;if(!b)return;for(let i=0;i<3;i++){lo[i]=Math.min(lo[i],b[i]);hi[i]=Math.max(hi[i],b[i+3])}});
  part.bbox=[...lo,...hi];const diag=Math.hypot(hi[0]-lo[0],hi[1]-lo[1],hi[2]-lo[2]);
  const totalA=R.reduce((q,r)=>q+r.facts.area,0);
  R.forEach(r=>{r.type=r.shape=shapeOf(r)});
  // tool axis of the part = the axis most holes/arcs share (area weighted)
  const tally={};R.forEach(r=>{if(r.facts.axis&&/Cylinder|Cone/.test(r.shape)){const a=r.facts.axis.map(v=>Math.round(Math.abs(v)*100)/100).join(',');tally[a]=(tally[a]||0)+r.facts.area}});
  const best=Object.entries(tally).sort((a,b)=>b[1]-a[1])[0];part.main_axis=best?best[0].split(',').map(Number):[0,0,1];
  const planes=R.filter(r=>r.shape===S_FLAT);
  planes.forEach(r=>{const s=r.facts.surfaces[0];r.n=s.axis;r.off=v3dot(s.point,s.axis)});
  // wall thickness of each flat region: nearest parallel plane that faces it and overlaps it
  const ovl=(a,b,n)=>[0,1,2].every(i=>Math.abs(n[i])>.5||(Math.min(a[i+3],b[i+3])-Math.max(a[i],b[i])>0));
  let thick=Infinity;
  planes.forEach(r=>{let w=Infinity;planes.forEach(q=>{if(q===r||Math.abs(v3dot(r.n,q.n))<.9995)return;
    const d=Math.abs(v3dot(v3sub(q.facts.centroid,r.facts.centroid),r.n));if(d>.05&&d<w&&ovl(r.facts.bbox,q.facts.bbox,r.n))w=d});
    r.wall_thickness=w<Infinity?w:null;
    if(w<Infinity&&r.facts.area>.01*totalA)thick=Math.min(thick,w)});
  part.thickness=thick<Infinity?+thick.toFixed(3):null;
  // per-region numbers
  R.forEach(r=>{
    const f=r.facts,p={},m={},cyl=(f.surfaces||[]).filter(s=>s.kind==='cylinder'),pl=(f.surfaces||[]).filter(s=>s.kind==='plane');
    p.area=+f.area.toFixed(2);p.area_share=+(f.area/totalA).toFixed(4);p.faces=f.face_count;p.cyl_faces=cyl.length;p.plane_faces=pl.length;
    const d=f.bbox?[0,1,2].map(i=>f.bbox[i+3]-f.bbox[i]):null;
    let ai=null;
    if(f.axis){ai=amax(f.axis);p.depth=f.extent_along_axis;p.access_alignment=+(Math.abs(v3dot(f.axis,part.main_axis))/Math.hypot(...part.main_axis)).toFixed(3)}
    else if(r.n){ai=amax(r.n);p.access_alignment=+(Math.abs(v3dot(r.n,part.main_axis))/Math.hypot(...part.main_axis)).toFixed(3)}
    else if(d)ai=d.indexOf(Math.min(...d));
    if(d&&ai!=null){const o=d.filter((_,i)=>i!==ai).sort((a,b)=>a-b);p.width=+o[0].toFixed(3);p.length=+o[1].toFixed(3);if(r.shape===S_FLAT||r.shape===S_FLATM)p.flat_length=p.width;p.min_dim=+Math.min(...d).toFixed(3)}
    r.ai=ai;
    if(f.radii&&f.radii.length){p.radius=Math.min(...f.radii);p.max_radius=Math.max(...f.radii);p.radius_count=f.radii.length;
      p.diameter=+(2*(r.shape===S_CONE?p.max_radius:p.radius)).toFixed(4);p.inner_radius=p.radius}
    if(cyl.length){p.concave_share=+(cyl.filter(s=>s.concave).length/cyl.length).toFixed(2);
      const ca=cyl.reduce((q,s)=>q+s.area,0),rm=cyl.reduce((q,s)=>q+s.radius,0)/cyl.length;
      if(f.extent_along_axis)p.fullness=+(ca/(2*Math.PI*rm*f.extent_along_axis)).toFixed(2)}
    if(r.wall_thickness!=null)p.wall_thickness=+r.wall_thickness.toFixed(3);
    if(part.thickness){const t=part.thickness;if(p.depth!=null)p.depth_over_t=+(p.depth/t).toFixed(2);if(p.radius)p.radius_over_t=+(p.radius/t).toFixed(2);if(p.min_dim!=null)p.min_dim_over_t=+(p.min_dim/t).toFixed(2)}
    r.params=p;r.measures=m;r.neighbors=f.neighbors||[];
  });
  // relations
  const withAx=R.filter(r=>r.facts.axis&&r.facts.surfaces.some(s=>s.kind==='cylinder'));
  R.forEach(r=>r.rel={coaxial:[],twins:[]});
  const csurf=r=>r.facts.surfaces.find(s=>s.kind==='cylinder');
  for(const a of withAx)for(const b of withAx){if(a===b)continue;const sa=csurf(a),sb=csurf(b);
    if(Math.abs(v3dot(sa.axis,sb.axis))<.9995)continue;
    const dv=v3sub(sb.point,sa.point),t=v3dot(dv,sa.axis),perp=Math.hypot(...dv.map((x,i)=>x-t*sa.axis[i]));
    if(perp<.02+1e-4*diag)a.rel.coaxial.push(b.id);
    if(a.shape===b.shape&&Math.abs(a.params.radius/b.params.radius-1)<.01&&a.shape!==S_FLAT)a.rel.twins.push(b.id)}
  for(const r of withAx){if(r.rel.twins.length<2){r.params.pattern_n=r.rel.twins.length+1;continue}
    const G=[r,...r.rel.twins.map(i=>RMAP[i])];r.params.pattern_n=G.length;
    const ax=csurf(r).axis,i0=amax(ax),ids=[0,1,2].filter(i=>i!==i0);
    const fc=fitCircle(G.map(g=>ids.map(i=>g.facts.centroid[i])));
    let eq=false;if(fc&&fc.res<.01*fc.R+.05){const pts=G.map(g=>ids.map(i=>g.facts.centroid[i]));const an=pts.map(([x,y])=>Math.atan2(y-fc.cy,x-fc.cx)).sort((a,b)=>a-b);
      const gp=an.map((x,i)=>(i?x-an[i-1]:x+2*Math.PI-an[an.length-1]));eq=Math.max(...gp)/Math.min(...gp)<1.15}
    r.params.on_circle=eq?1:0;if(r.params.on_circle)r.params.pitch_diameter=+(2*fc.R).toFixed(2)}
  // gaps between cut-like regions and to the part outline (from HAI bounding boxes)
  const cut=r=>[S_CCF,S_CONE,S_FC,S_STEP,S_FLATM].includes(r.shape)&&r.ai!=null;
  const gap=(a,b,ids)=>Math.hypot(...ids.map(i=>Math.max(0,b[i]-a[i+3],a[i]-b[i+3])));
  R.filter(cut).forEach(r=>{
    const ids=[0,1,2].filter(i=>i!==r.ai),b=r.facts.bbox;let nc=Infinity;
    for(const q of R){if(q===r||!cut(q)||r.rel.coaxial.includes(q.id))continue;const g=gap(b,q.facts.bbox,ids);if(g<nc)nc=g}
    const te=Math.min(...ids.map(i=>Math.min(b[i]-lo[i],hi[i]-b[i+3])));
    r.measures.to_cutout=nc<Infinity?+nc.toFixed(3):null;r.measures.to_edge=+te.toFixed(3);r.measures.min_wall=+Math.min(nc,te).toFixed(3)});
}
/* measures that need concepts (distance to the nearest Bend), after the vocabulary has been applied */
function finishMeasures(){
  const C=S.lib.concepts;if(!C.Bend)return;
  const bends=REG.regions.filter(r=>r.concepts.includes('Bend'));
  const gap3=(a,b)=>Math.hypot(...[0,1,2].map(i=>Math.max(0,b[i]-a[i+3],a[i]-b[i+3])));
  REG.regions.forEach(r=>{delete r.measures.to_bend;delete r.measures.nearest_bend;
    if(!bends.length||!r.facts.bbox||r.concepts.includes('Bend'))return;let best=Infinity,bid=null;
    for(const b of bends){const g=gap3(r.facts.bbox,b.facts.bbox);if(g<best){best=g;bid=b.id}}
    if(bid){r.measures.to_bend=+best.toFixed(3);r.measures.nearest_bend=bid}});
}
function fromHai(d){
  const parts=[{id:'base',name:d.part.file,file:d.part.file,faces:d.part.faces,units:'mm'}];
  const regions=d.regions.map(r=>{const f=r.facts;
    return {id:r.id,part:'base',type:'',label:r.id,faces:r.faces,params:{},measures:{},bbox:f.bbox,centroid:f.centroid,
      confidence:r.source==='fallback'?.5:+(r.interest||.7).toFixed(2),pmi:{chars:[],datums:[]},neighbors:f.neighbors||[],facts:f,src:r.source}});
  return {contract:'hai.regions/0.2',source:d.source,parts,regions,setups:{}};
}
/* ================= PMI (from the Exchange JSON export) ================= */
/* PMI of the source part, carried to the new job through the HAI region map (map_parts): a markup on a source region
   lands on the paired target region. Nothing is drawn on the target; the PMI becomes part of the region's facts. */
/* ================= vocabulary engine (the Ontology Connector, geometry side) ================= */
function dig(o,p){for(const k of p.split('.')){if(o==null)return undefined;o=o[k]}return o}
function getPath(r,path){
  let m=path.match(/^(min|max)\((.+)\)$/);
  if(m){const a=getPath(r,m[2]);return Array.isArray(a)&&a.length?Math[m[1]](...a):undefined}
  if(path.includes('->')){const [a,b]=path.split('->');const t=RMAP[getPath(r,a)];return t?getPath(t,b):undefined}
  if(path.startsWith('@part.')){const p=PART[r.part]||REG.parts[0];return p?dig(p,path.slice(6)):undefined}
  return dig(r,path);
}
function resolve(r,spec){const L=Array.isArray(spec)?spec:[spec];for(const s of L){const v=getPath(r,s);if(v!=null&&!(typeof v==='number'&&isNaN(v)))return v}return undefined}
const cmpOp={'==':(a,b)=>a==b,'!=':(a,b)=>a!=b,'>=':(a,b)=>a>=b,'<=':(a,b)=>a<=b,'>':(a,b)=>a>b,'<':(a,b)=>a<b};
function related(r,rel){
  if(rel==='owner'){const o=RMAP[r.params&&r.params.owner];return o?[o]:[]}
  if(rel==='neighbors')return (r.neighbors||[]).map(i=>RMAP[i]).filter(Boolean);
  if(rel==='coaxial'||rel==='twins')return ((r.rel&&r.rel[rel])||[]).map(i=>RMAP[i]).filter(Boolean);
  return [];
}
const hasPmi=(r,t)=>((r.pmi&&r.pmi.chars)||[]).some(c=>t==='*'||c.type===t)||(t==='*'&&((r.pmi&&r.pmi.datums)||[]).length>0);
/* returns a string (why it matched) or null */
function cond(r,c,have,self){
  if(c.path!=null){const v=getPath(r,c.path);
    if(c.op==='exists')return v!=null?c.path+' is present':null;
    if(c.op==='missing')return v==null?c.path+' is absent':null;
    let val=c.value;if(typeof val==='string'&&val.startsWith('@self.'))val=getPath(self||r,val.slice(6));
    const f=cmpOp[c.op];return v!=null&&val!=null&&f&&f(v,val)?`${c.path} ${c.op} ${typeof c.value==='string'&&c.value.startsWith('@self.')?'this '+c.value.slice(6)+' ('+fmt(val)+')':c.value}`:null}
  if(c.has_pmi!=null){return hasPmi(r,c.has_pmi)?(c.has_pmi==='*'?'carries PMI':'carries a '+c.has_pmi+' tolerance'):null}
  if(c.has_datum){return ((r.pmi&&r.pmi.datums)||[]).length?'is datum '+r.pmi.datums.join(', '):null}
  if(c.concept)return have.includes(c.concept)?'is '+c.concept:null;
  if(c.not)return cond(r,c.not,have,self)==null?'does not match '+JSON.stringify(c.not).slice(0,60):null;
  if(c.all){const ws=c.all.map(x=>cond(r,x,have,self));return ws.every(Boolean)?ws.join(' and '):null}
  if(c.any){for(const x of c.any){const w=cond(r,x,have,self);if(w)return w}return null}
  if(c.related){
    const hits=[];
    for(const rel of c.related)for(const t of related(r,rel)){
      const ws=(c.where||[]).map(x=>cond(t,x,t.concepts||[],r));
      if(ws.every(Boolean))hits.push(t.id+(ws[0]?' ('+ws[0]+')':''));
    }
    const need=c.min||1;if(hits.length<need||(c.max!=null&&hits.length>c.max))return null;
    return `${hits.length} ${c.related.join('/')}: ${hits.slice(0,3).join(', ')}${hits.length>3?'…':''}`;
  }
  return null;
}
function connect(){
  const C=S.lib.concepts;REG.regions.forEach(r=>{r.concepts=[];r.why={};r.direct=[]});
  // pass 1: concepts whose condition does not need related regions' concepts
  for(let pass=0;pass<3;pass++){
    for(const r of REG.regions){
      for(const [id,c] of Object.entries(C)){
        if(r.direct.includes(id))continue;
        let why=[];
        if(c.from){if(!c.from.includes(r.type))continue;why.push('type '+r.type)}
        if(c.parent&&!c.from&&!(c.where||[]).length){if(!(r.concepts.includes(c.parent)))continue;why.push('is '+c.parent)}
        let ok=true;for(const w of (c.where||[])){const m=cond(r,w,r.concepts,r);if(!m){ok=false;break}why.push(m)}
        if(!ok)continue;
        if(!c.from&&!c.parent&&!(c.where||[]).length)continue;
        r.direct.push(id);r.why[id]=why.join(' · ');
        let a=id;while(a&&C[a]){if(!r.concepts.includes(a))r.concepts.push(a);a=C[a].parent}
      }
    }
  }
  CON_COL={};Object.keys(C).filter(k=>!C[k].abstract).forEach((k,i)=>CON_COL[k]=PAL2[i%PAL2.length]);
  finishMeasures();S.connected=true;
}
const ontOn=()=>S.connected&&S.ont;
function primaryConcept(r){return (r.direct||[]).slice().reverse().find(c=>CON_COL[c])||r.concepts.find(c=>CON_COL[c])}
/* ================= rulebook mapping (the Ontology Connector, rulebook side) ================= */
const EXPR=/^[\w+\-*/().,\s]+$/;
function idents(e){return (e.match(/[A-Za-z_]\w*/g)||[]).filter(x=>!['max','min'].includes(x))}
function validate(raw){
  const lib=S.lib,warns=[],bad=[];const m={};
  if(!raw||typeof raw!=='object')return {err:'No answer.'};
  const known=t=>lib.concepts[t];
  m.targets=(raw.targets||[]).filter(t=>{if(known(t))return true;bad.push(t);return false});
  if(!m.targets.length)return {err:`This vocabulary has no concept for ${bad.length?bad.map(b=>'“'+b+'”').join(', '):'this clause'}.`,bad};
  if(bad.length)warns.push('Dropped, not in this vocabulary: '+bad.join(', ')+'.');
  if(!lib.measures[raw.measure])return {err:`This vocabulary has no measure “${raw.measure}”.`,bad:[raw.measure]};
  m.measure=raw.measure;
  if(!['>=','<='].includes(raw.cmp))return {err:'Comparator must be >= or <=.'};
  m.cmp=raw.cmp;
  const inputs=(raw.inputs||[]).filter(i=>i&&/^[a-z_][a-z0-9_]*$/.test(i.id||''));m.inputs=inputs;
  const okv=new Set([...Object.keys(lib.variables||{}),...inputs.map(i=>i.id)]);
  const chk=(e,what)=>{if(typeof e!=='string'||!EXPR.test(e))return `${what} is not a plain arithmetic expression.`;const u=idents(e).find(x=>!okv.has(x));return u?`${what} uses “${u}”, which this vocabulary and the rule inputs do not define.`:null};
  let er=chk(String(raw.limit),'The limit');if(er)return {err:er};m.limit=String(raw.limit);
  if(raw.warn_limit!=null){er=chk(String(raw.warn_limit),'The warning limit');if(er)return {err:er};m.warn_limit=String(raw.warn_limit)}
  if(raw.limit_by_concept){m.limit_by_concept={};for(const [k,v] of Object.entries(raw.limit_by_concept)){if(!known(k)){warns.push('Per-concept limit skipped, not in this vocabulary: '+k+'.');continue}er=chk(String(v),'The limit for '+k);if(er)return {err:er};m.limit_by_concept[k]=String(v)}}
  m.exclude=(raw.exclude||[]).filter(t=>{if(known(t))return true;warns.push('Exclusion skipped, not in this vocabulary: '+t+'. Those regions are checked after all.');return false});
  m.overrides=(raw.overrides||[]).filter(o=>{if(known(o.concept))return true;warns.push('Special case skipped, not in this vocabulary: '+o.concept+'.');return false});
  if(raw.on_fail&&['fail','warn','needs_info'].includes(raw.on_fail))m.on_fail=raw.on_fail;
  m.confidence=Math.max(0,Math.min(1,+raw.confidence||.7));m.rationale=raw.rationale||'';
  return {m,warns};
}
/* ================= checks (the application) ================= */
function varsFor(r){
  const v={};for(const [k,spec] of Object.entries(S.lib.variables||{})){const x=resolve(r,spec);if(typeof x==='number')v[k]=x}
  for(const [k,x] of Object.entries(S.inputs)){const n=parseFloat(x);if(!isNaN(n))v[k]=n}
  return v;
}
function evalExpr(expr,vars){
  const names=Object.keys(vars);
  return Function(...names,'max','min',`return (${expr})`)(...names.map(n=>vars[n]),Math.max,Math.min);
}
function runChecks(){
  const out={};
  for(const rule of S.rb.rules){
    const rm=S.rmap&&S.rmap[rule.id];if(!rm||!rm.m||S.use[rule.id]===false)continue;
    const m=rm.m,meas=S.lib.measures[m.measure];const list=[];let excluded=0;
    const missing=(m.inputs||[]).filter(i=>S.inputs[i.id]==null||S.inputs[i.id]==='');
    for(const r of REG.regions){
      const hit=m.targets.find(t=>r.concepts.includes(t));if(!hit)continue;
      if(m.exclude.some(t=>r.concepts.includes(t))){excluded++;continue}
      const vars=varsFor(r),val=resolve(r,meas.path);
      const inst={rule:rule.id,region:r.id,concept:primaryConcept(r)||hit,val,unit:meas.unit,vars};
      let expr=m.limit;if(m.limit_by_concept)for(const c of r.concepts){if(m.limit_by_concept[c]){expr=m.limit_by_concept[c];break}}
      inst.limExpr=expr;
      if(missing.length){inst.status='needs_info';inst.note='Needs '+missing.map(i=>i.label).join(', ')+'.'}
      else{
        let lim;try{lim=evalExpr(expr,vars);if(!isFinite(lim))throw 0}catch(e){lim=null}
        inst.limit=lim;
        if(lim==null){inst.status='needs_info';inst.note='A value used by the limit is not available for this region.'}
        else if(val==null){inst.status='needs_info';inst.note='This region does not report “'+meas.label+'”.'}
        else{
          const up=m.cmp==='<=';const ok=up?val<=lim+1e-9:val>=lim-1e-9;
          if(ok){inst.status='pass';if(up?val>lim*.95:val<lim*1.05)inst.note='Within 5% of the limit.'}
          else{let wl=null;try{if(m.warn_limit)wl=evalExpr(m.warn_limit,vars)}catch(e){}
            if(wl!=null&&(up?val<=wl+1e-9:val>=wl-1e-9)){inst.status='warn';inst.note='Misses the recommended limit, inside the feasible one.'}
            else inst.status=m.on_fail||'fail'}
        }
      }
      for(const o of m.overrides||[])if(r.concepts.includes(o.concept)&&(o.from||[]).includes(inst.status)){inst.status=o.status;inst.note=o.note;inst.by=o.concept;break}
      list.push(inst);
    }
    out[rule.id]={list,excluded,rm,rule};
  }
  return out;
}
/* ================= loading ================= */


/* ================= Demo 02: extra machining facts, tuned on the NIST test parts =================
   Additive only: the v3 params and measures above are unchanged, so the v3 vocabularies give the same results.
   The "Machining · tuned on NIST" vocabulary reads these. Found by running the v3 vocabulary over 10 NIST parts
   (864 HAI regions): bounding-box walls of touching regions read 0, hole depth included the drill point, profile
   corners were checked as cavity corners, and blends, chamfers, cones and free-form faces had no word. */
function deriveMachining() {
  const R = REG.regions, part = REG.parts[0], b = part.bbox;
  if (!b) return;
  const ext = [0, 1, 2].map((i) => b[i + 3] - b[i]);
  const along = (ax) => ax.reduce((q, v, i) => q + Math.abs(v) * ext[i], 0);
  const csurf = (r) => r.facts.surfaces.find((x) => x.kind === 'cylinder' && x.axis);
  R.forEach((r) => {
    const f = r.facts, p = r.params, bc = f.boundary_convexity || {}, surf = f.surfaces || [];
    // HAI edge convexity of the region boundary: 1 concave, 2 convex (sharp), 3 smooth (tangent)
    p.concave_edges = bc['1'] || 0; p.convex_edges = bc['2'] || 0; p.tangent_edges = bc['3'] || 0;
    // open at both ends: the region runs the full height of the part along its axis (a through cut or the outer profile)
    const ax = f.axis || r.n;
    if (ax && p.depth != null) { const L = along(ax); p.part_extent = +L.toFixed(3); p.open_both_ends = p.depth >= 0.98 * L ? 1 : 0; }
    // hole depth without the drill point: tip length = r / tan(cone half angle)
    if (p.depth != null && p.radius) {
      const tip = surf.find((x) => x.kind === 'cone' && x.concave && x.half_angle > 0.2 && x.half_angle < 1.4);
      p.hole_depth = +(tip ? Math.max(0, p.depth - p.radius / Math.tan(tip.half_angle)) : p.depth).toFixed(3);
    }
    // access: along the main axis, from the side (a second 3-axis setup), or angled (4/5 axis or a fixture)
    if (p.access_alignment != null) { p.side = p.access_alignment <= 0.1 ? 1 : 0; p.angled = p.access_alignment > 0.1 && p.access_alignment < 0.99 ? 1 : 0; }
    // surface families
    const n = surf.length || 1, cnt = (k) => surf.filter((x) => x.kind === k).length;
    p.blend = surf.length && surf.every((x) => x.kind === 'torus' || x.kind === 'sphere') ? 1 : 0;
    p.freeform_share = +(cnt('freeform') / n).toFixed(2);
    if (surf.length && surf.every((x) => x.kind === 'cone')) { p.only_cone = 1; p.cone_concave = surf.some((x) => x.concave) ? 1 : 0; }
    if (r.shape === S_FLAT && p.access_alignment != null) p.tilted = p.angled;
    // only cone + cylinder faces (a drilled hole); larger compound regions with a cone are something else
    const ks = Object.keys(f.surface_kinds || {});
    p.cone_cyl_only = ks.length === 2 && ks.includes('cone') && ks.includes('cylinder') ? 1 : 0;
    // concave cylinders of the region: on one shared axis (a counterbore) or side by side, parallel (a keyhole)
    const cc = surf.filter((x) => x.kind === 'cylinder' && x.concave && x.axis && x.point && x.radius);
    if (cc.length >= 2) {
      const rmax = Math.max(...cc.map((x) => x.radius)), a0 = cc[0].axis;
      const par = cc.every((x) => Math.abs(x.axis[0] * a0[0] + x.axis[1] * a0[1] + x.axis[2] * a0[2]) > 0.999);
      const off = (x) => { const w = [0, 1, 2].map((i) => x.point[i] - cc[0].point[i]), t = w[0] * a0[0] + w[1] * a0[1] + w[2] * a0[2];
        return Math.hypot(...w.map((v, i) => v - t * a0[i])); };
      p.cyl_parallel = par ? 1 : 0;
      p.coaxial_cyls = par && cc.every((x) => off(x) < 0.05 * rmax) ? 1 : 0;
      p.cyl_radius_ratio = +(rmax / Math.min(...cc.map((x) => x.radius))).toFixed(3);
      p.hole_diameter = +(2 * rmax).toFixed(4); // the largest concave cylinder: the hole of a keyhole or a counterbore
    }
    // planes lying on the part's bounding box: the outer envelope of the stock
    p.on_envelope = surf.filter((x) => x.kind === 'plane' && x.axis && x.point).filter((x) => {
      const i = amax(x.axis); return Math.abs(Math.abs(x.axis[i]) - 1) < 1e-3 && Math.min(Math.abs(x.point[i] - b[i]), Math.abs(x.point[i] - b[i + 3])) < 1e-3 * Math.hypot(...ext) + 1e-6;
    }).length;
  });
  // exact wall between cuts: parallel cylinders -> axis distance minus both radii; others -> bounding-box gap when
  // the boxes are apart. Touching regions (HAI neighbours) and coaxial ones are one feature, not a wall.
  const cut = (r) => [S_CCF, S_CONE, S_FC, S_STEP, S_FLATM].includes(r.shape) && r.ai != null;
  const cuts = R.filter(cut);
  const gap = (a, c, ids) => Math.hypot(...ids.map((i) => Math.max(0, c[i] - a[i + 3], a[i] - c[i + 3])));
  for (const r of cuts) {
    const sa = csurf(r), ids = [0, 1, 2].filter((i) => i !== r.ai);
    let best = Infinity;
    for (const q of cuts) {
      if (q === r || r.rel.coaxial.includes(q.id) || r.neighbors.includes(q.id) || q.neighbors.includes(r.id)) continue;
      const sb = csurf(q);
      let w = null;
      if (sa && sb && Math.abs(v3dot(sa.axis, sb.axis)) > 0.9995) {
        const dv = v3sub(sb.point, sa.point), t = v3dot(dv, sa.axis), perp = Math.hypot(...dv.map((x, i) => x - t * sa.axis[i]));
        const ww = perp - (r.params.max_radius || 0) - (q.params.max_radius || 0);
        // only when the two are side by side along the axis (their extents overlap), else the box gap is the wall
        const ov = [0, 1, 2].every((i) => Math.abs(sa.axis[i]) < 0.5 || Math.min(r.facts.bbox[i + 3], q.facts.bbox[i + 3]) - Math.max(r.facts.bbox[i], q.facts.bbox[i]) > 0);
        if (ww > 0 && ov) w = ww;
      }
      if (w == null) { const g = gap(r.facts.bbox, q.facts.bbox, ids); if (g > 0) w = g; }
      if (w != null && w < best) best = w;
    }
    r.measures.wall_exact = best < Infinity ? +best.toFixed(3) : null;
    const te = r.measures.to_edge;
    const vals = [r.measures.wall_exact, te > 0 ? te : null].filter((v) => v != null);
    r.measures.min_wall_exact = vals.length ? Math.min(...vals) : null;
  }
  // setup directions: distinct access axes of the cut features
  const dirs = new Set(cuts.map((r) => (r.facts.axis || r.n || [0, 0, 0]).map((v) => Math.round(Math.abs(v) * 10) / 10).join(',')));
  part.setup_axes = dirs.size;
}

// ---------------- Demo 02 API ----------------
export { haiName, shapeOf, fmt };
// facts: /api/facts answer (hai.regions/0.2) -> a model with derived shapes, numbers and relations
export function prepare(facts) {
  REG = fromHai(facts); RMAP = {}; PART = {};
  REG.regions.forEach((r) => (RMAP[r.id] = r)); REG.parts.forEach((p) => (PART[p.id] = p));
  derive();
  deriveMachining();
  const f2r = new Map(); REG.regions.forEach((r) => r.faces.forEach((f) => f2r.set(f, r)));
  return { reg: REG, rmap: RMAP, part: PART, f2r, connectedTo: null };
}
function use(model, lib) { REG = model.reg; RMAP = model.rmap; PART = model.part; S.lib = lib; }
// tag every region of the model with the concepts of the vocabulary (returns the concept colours)
export function applyVocabulary(model, lib) {
  use(model, lib); connect(); model.connectedTo = lib.id; model.conCol = CON_COL; return CON_COL;
}
export function primary(model, r) { CON_COL = model.conCol || {}; return primaryConcept(r); }
// rulebook -> {ruleId: {m, warns} | {err}} from the answers saved in the rulebook (the scripted LLM step)
export function mapRulebook(lib, rb) {
  S.lib = lib; const out = {}, inputs = {};
  for (const rule of rb.rules) {
    const v = validate(rule.saved_llm_answer);
    out[rule.id] = v;
    if (v.m) for (const i of v.m.inputs || []) if (inputs[i.id] == null && i.default != null) inputs[i.id] = String(i.default);
  }
  return { rmap: out, inputs };
}
export function checks(model, lib, rb, mapped, useFlags = {}) {
  use(model, lib); S.rb = rb; S.rmap = mapped.rmap; S.inputs = { ...mapped.inputs }; S.use = { ...useFlags };
  return runChecks();
}
// one LLM answer (live or saved) -> {m, warns} | {err}, validated against the vocabulary
export function validateAnswer(lib, raw) { S.lib = lib; return validate(raw); }
// the ontology regions of a part that a set of faces touches, most overlapping first
export function regionsOfFaces(model, faces) {
  const n = new Map();
  for (const f of faces) { const r = model.f2r.get(f); if (r) n.set(r, (n.get(r) || 0) + 1); }
  return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([r]) => r);
}
