import fs from 'fs';
let src = fs.readFileSync('extension.js','utf8').replace(/^import .*$/gm,'').replace('export default class','globalThis.Ext = class');
const timers=[]; let id=0;
class Obj { constructor(){this.h={};this.classes=new Set();this.children=[];this.effects={};this.mapped=true;}
  connectObject(){} disconnectObject(){} connect(){return ++id} connect_after(){return ++id} disconnect(){}
  get_children(){return this.children} get_first_child(){return this.children[0]}
  add_style_class_name(c){this.classes.add(c)} remove_style_class_name(c){this.classes.delete(c)} has_style_class_name(c){return this.classes.has(c)}
  get_effect(n){return this.effects[n]} add_effect_with_name(n,e){this.effects[n]=e} remove_effect(e){for(const k in this.effects) if(this.effects[k]===e) delete this.effects[k]} remove_effect_by_name(n){delete this.effects[n]}
  get_transformed_position(){return [10,0]} get_transformed_size(){return [100,32]} queue_redraw(){} destroy(){} }
class Icon extends Obj{ constructor(name,size=-1,gicon=null){super();this.icon_name=name;this.icon_size=size;this.height=size>0?size:16;this.gicon=gicon;} }
class Label extends Obj{ constructor(){super();this.attrs=null;this.clutter_text={set_attributes:a=>this.attrs=a};} }
class Emblemed{ constructor(i){this.i=i} get_icon(){return this.i} }
class Pixbuf{ constructor(d){this.d=d} get_pixels(){return this.d} get_width(){return 4} get_height(){return 4} get_n_channels(){return 4} get_rowstride(){return 16} }
const sym=new Icon('audio-volume-high-symbolic'); const black=new Uint8Array(64); for(let i=3;i<64;i+=4) black[i]=255;
const tray=new Icon(null,16,new Emblemed(new Pixbuf(black))); const label=new Label();
const button=new Obj(); button.children=[sym,tray,label];
const bin=new Obj(); bin.child=button;
const box=()=>new Obj(); const left=box(),center=box(),right=box(); right.children=[bin];
const vals={'style':'macos','mode':'auto','light-color':'#ffffff','dark-color':'#000000','halo':true,'subtle-shadow':true,'image-icons':'smart','image-icons-gate':true,'image-icons-exclude':'','icon-scale':100,'text-scale':100,'icon-boldness':0,'transparent-panel':true,'panel-opacity':0,'blur':false,'blur-mode':'static','blur-radius':24,'blur-tint-color':'#000000','blur-tint-opacity':20,'poll-interval':5000,'hysteresis':15,'debug':false};
let onChanged, sheetLoads=0, pixel=20;
const settings=new Obj(); settings.get_int=k=>vals[k]; settings.get_boolean=k=>vals[k]; settings.get_string=k=>vals[k]; settings.connectObject=(_s,f)=>onChanged=f;
const panel=new Obj(); Object.assign(panel,{_leftBox:left,_centerBox:center,_rightBox:right});
globalThis.Main={panel,overview:new Obj(),layoutManager:Object.assign(new Obj(),{panelBox:{visible:true},uiGroup:new Obj()})};
globalThis.global={stage:{width:1920,height:1080},display:new Obj(),window_manager:new Obj()};
const theme={load_stylesheet(){sheetLoads++},unload_stylesheet(){}};
const ctx=Object.assign(new Obj(),{scale_factor:2,get_theme:()=>theme});
const stS=Object.assign(new Obj(),{reducedMotion:0});
globalThis.St={Icon,Label,ThemeContext:{get_for_stage:()=>ctx},Settings:{get:()=>stS},ReducedMotion:{REDUCE:1}};
globalThis.GLib={get_monotonic_time:()=>Date.now()*1000,timeout_add:(p,ms,f)=>{timers.push({id:++id,f});return id},source_remove:i=>{const k=timers.findIndex(t=>t.id===i);if(k>=0)timers.splice(k,1)},PRIORITY_DEFAULT:0,PRIORITY_LOW:1,SOURCE_REMOVE:false,SOURCE_CONTINUE:true,get_user_runtime_dir:()=>'/tmp',build_filenamev:a=>a.join('/')};
globalThis.Gio={_promisify(){},Settings:class extends Obj{},File:{prototype:{},new_for_path:()=>({replace_contents(){},delete(){}})},FileCreateFlags:{},EmblemedIcon:Emblemed,ThemedIcon:class{},FileIcon:class{},BytesIcon:class{}};
globalThis.GdkPixbuf={Pixbuf};
globalThis.GObject={registerClass:C=>class{constructor(){this.u={};this._last='';}set_uniform_value(n,v){this.u[n]=v.v}queue_repaint(){}setParams(...a){this.p=a}},Value:class{init(){}set_float(v){this.v=v}},TYPE_FLOAT:0};
globalThis.Clutter={ShaderEffect:class{}}; globalThis.Cogl={};
globalThis.Shell={Screenshot:class{async pick_color(){return [{red:pixel,green:pixel,blue:pixel}]}}};
globalThis.Extension=class{getSettings(){return settings}};
new Function(src)();
const e=new globalThis.Ext(); 
const wait=()=>new Promise(r=>setTimeout(r,5));
const flush=async()=>{for(let n=0;n<6;n++){const batch=timers.splice(0).slice(0,20);for(const t of batch) if(t.f()===true){}; await wait();}};
const ok=(c,m)=>{console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode=1};
e.enable(); await flush();
ok(button.classes.has('apc-light'),'dark background gives light text');
ok(tray.effects['apc-mono']?.p[0]===2,'black tray icon on dark bar is remapped (emblem unwrapped)');
pixel=240; await e._update(); await flush(); 
ok(button.classes.has('apc-dark'),'light background gives dark text');
ok(!tray.effects['apc-mono'],'black icon on light bar is left alone (gating)');
for(const s of [110,120,130,140,150]){vals['icon-scale']=s; onChanged(settings,'icon-scale');}
const before=sheetLoads; await flush();
ok(sheetLoads-before===1,`five slider steps cause one stylesheet load (got ${sheetLoads-before})`);
for(let i=0;i<200;i++) e._restyle();
ok(tray.icon_size===24&&tray.height===48,`200 restyles keep tray icon at 24 (size ${tray.icon_size}, height ${tray.height})`);
ok(sym.icon_size===-1,'symbolic icon size is left to CSS');
for(let i=0;i<50;i++){tray.icon_size=(i%2?16:24); e._restyle();}
ok(tray.icon_size===24,'another extension resetting the size cannot make it compound');
vals['icon-scale']=100; onChanged(settings,'icon-scale'); await flush();
ok(tray.icon_size===16&&tray.height===16,'defaults restore size');
vals['icon-scale']=150; vals['style']='per-item'; onChanged(settings,'style'); await flush(); await e._update(); await flush();
e.disable();
ok(tray.icon_size===16&&!tray.effects['apc-mono']&&button.classes.size===0,'disable undoes everything');
