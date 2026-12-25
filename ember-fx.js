/* =====================================================================
   EmberFX — cursor smoke + dust (WebGL2, no dependencies)

   Smoke is a small fluid simulation. Dust is 16k particles carried by the
   same currents. Everything is born at the pointer, is stronger when the
   mouse moves faster, calms down over text and fades on its own.

   Usage:
     const fx = EmberFX({
       canvas: document.querySelector('canvas'), // full-screen, behind content
       style: 'ember',              // key from EmberFX.STYLES
       calmSelector: 'p,.read',     // emission drops over these elements
       idleDemo: true,              // draws by itself until the mouse moves
       params: { smoke: .9 }        // override any key from DEFAULTS
     });
     fx.setStyle('ion');
     fx.destroy();
   ===================================================================== */
(function(){
function EmberFX(opts){
opts=opts||{};
const DEFAULTS={
  simRes:128, dyeRes:640, pressureIters:20,
  curl:12,          // swirl, gives the smoke its folds
  velDiss:.9,       // motion calms down
  dyeDiss:1.15,     // smoke fades (bigger = faster)
  force:3800,       // how hard the cursor stirs the air
  radius:.0032,     // smoke brush
  smoke:.9,         // smoke brightness
  spark:1,          // dust brightness
  particles:128,    // 128 × 128 = 16384 dust grains
  readCalm:.3       // emission over text (0–1)
};
const P=Object.assign({},DEFAULTS,opts.params||{});
function resolve(name){const s=EmberFX.STYLES[name]||EmberFX.STYLES.ember;Object.assign(P,DEFAULTS,opts.params||{});for(const k in DEFAULTS)if(k in s)P[k]=s[k];return s}
let styleName=opts.style||'ember',STYLE=resolve(styleName);

const canvas=opts.canvas;
const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,premultipliedAlpha:false});
const OK=!!(gl&&gl.getExtension('EXT_color_buffer_float'));
if(OK)gl.getExtension('OES_texture_float_linear');

const VS=`#version 300 es
precision highp float;
in vec2 aPos;uniform vec2 texelSize;out vec2 vUv,vL,vR,vT,vB;
void main(){vUv=aPos*.5+.5;vL=vUv-vec2(texelSize.x,0.);vR=vUv+vec2(texelSize.x,0.);vT=vUv+vec2(0.,texelSize.y);vB=vUv-vec2(0.,texelSize.y);gl_Position=vec4(aPos,0.,1.);}`;
const H=`#version 300 es
precision highp float;precision highp sampler2D;
in vec2 vUv,vL,vR,vT,vB;out vec4 o;
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
`;
const FS={
splat:H+`uniform sampler2D uTarget;uniform float aspect,radius;uniform vec3 color;uniform vec2 point;
void main(){vec2 p=vUv-point;p.x*=aspect;o=vec4(texture(uTarget,vUv).xyz+color*exp(-dot(p,p)/radius),1.);}`,
advect:H+`uniform sampler2D uVelocity,uSource;uniform vec2 simTexel;uniform float dt,dissipation,fade;
void main(){vec2 c=vUv-dt*texture(uVelocity,vUv).xy*simTexel;o=max(texture(uSource,c)/(1.+dissipation*dt)-fade*dt,0.);o.a=1.;}`,
divergence:H+`uniform sampler2D uVelocity;
void main(){float L=texture(uVelocity,vL).x,R=texture(uVelocity,vR).x,T=texture(uVelocity,vT).y,B=texture(uVelocity,vB).y;vec2 C=texture(uVelocity,vUv).xy;
if(vL.x<0.)L=-C.x;if(vR.x>1.)R=-C.x;if(vT.y>1.)T=-C.y;if(vB.y<0.)B=-C.y;o=vec4(.5*(R-L+T-B),0.,0.,1.);}`,
curl:H+`uniform sampler2D uVelocity;
void main(){float L=texture(uVelocity,vL).y,R=texture(uVelocity,vR).y,T=texture(uVelocity,vT).x,B=texture(uVelocity,vB).x;o=vec4(.5*(R-L-T+B),0.,0.,1.);}`,
vorticity:H+`uniform sampler2D uVelocity,uCurl;uniform float curl,dt;
void main(){float L=texture(uCurl,vL).x,R=texture(uCurl,vR).x,T=texture(uCurl,vT).x,B=texture(uCurl,vB).x,C=texture(uCurl,vUv).x;
vec2 f=.5*vec2(abs(T)-abs(B),abs(R)-abs(L));f/=length(f)+1e-4;f*=curl*C;f.y*=-1.;
o=vec4(clamp(texture(uVelocity,vUv).xy+f*dt,-1000.,1000.),0.,1.);}`,
pressure:H+`uniform sampler2D uPressure,uDivergence;
void main(){float L=texture(uPressure,vL).x,R=texture(uPressure,vR).x,T=texture(uPressure,vT).x,B=texture(uPressure,vB).x;o=vec4((L+R+B+T-texture(uDivergence,vUv).x)*.25,0.,0.,1.);}`,
gradient:H+`uniform sampler2D uPressure,uVelocity;
void main(){float L=texture(uPressure,vL).x,R=texture(uPressure,vR).x,T=texture(uPressure,vT).x,B=texture(uPressure,vB).x;o=vec4(texture(uVelocity,vUv).xy-vec2(R-L,T-B),0.,1.);}`,
clear:H+`uniform sampler2D uTexture;uniform float value;void main(){o=value*texture(uTexture,vUv);}`,
// smoke on a near-black background
display:H+`uniform sampler2D uDye;uniform float gain,time;uniform vec2 res,dyeTexel;
float den(vec2 uv){vec3 d=texture(uDye,uv).rgb;return d.r+d.g+d.b;}
void main(){vec3 d=texture(uDye,vUv).rgb;
  vec2 e=dyeTexel*2.;float gx=den(vUv+vec2(e.x,0.))-den(vUv-vec2(e.x,0.)),gy=den(vUv+vec2(0.,e.y))-den(vUv-vec2(0.,e.y));
  float lit=clamp(.78+(gx*-.6+gy*.8)*3.2,.35,1.6);      // light from the top-left carves folds into the smoke
  vec3 c=(1.-exp(-d*1.6))*gain*lit;
  c=c*c*(3.-2.*min(c,1.));
  vec2 q=vUv-.5;q.x*=res.x/res.y;
  vec3 bg=vec3(.024,.02,.03)*(1.-dot(q,q)*.6);
  float g=hash(gl_FragCoord.xy+fract(time)*100.)-.5;
  o=vec4(bg+c+g*.012,1.);}`,
// dust: positions live in a float texture, one texel per grain
particles:H+`uniform sampler2D uP,uVel;uniform vec2 a,b,simTexel;uniform float emit,dt,time,aspect;
void main(){vec4 p=texture(uP,vUv);
  if(p.z<=0.){
    if(hash(vUv*913.7+time)<emit){
      float t=hash(vUv*37.1+time*1.7),ang=hash(vUv+time*3.1)*6.2832,r=pow(hash(vUv*7.3+time),.7)*.03;
      p=vec4(mix(a,b,t)+vec2(cos(ang)/aspect,sin(ang))*r,1.,hash(vUv*3.3));
    }else{o=p;return;}
  }
  vec2 v=texture(uVel,p.xy).xy*simTexel;
  vec2 n=vec2(sin(p.y*36.+time*1.3+p.w*6.),cos(p.x*36.-time*1.1+p.w*5.))*.01;
  p.xy+=(v*.9+n+vec2(0.,.006))*dt;
  p.z-=dt/(1.1+p.w*2.2);
  o=p;}`
};
const PVS=`#version 300 es
precision highp float;precision highp sampler2D;
uniform sampler2D uP;uniform float side,dpr,time;uniform vec3 c1,c2;
out float vA;out vec3 vC;
void main(){int i=gl_VertexID;vec4 p=texelFetch(uP,ivec2(i%int(side),i/int(side)),0);
  if(p.z<=0.){gl_Position=vec4(2.,2.,0.,1.);gl_PointSize=0.;vA=0.;return;}
  gl_Position=vec4(p.xy*2.-1.,0.,1.);
  float big=step(.93,p.w);
  gl_PointSize=(1.+p.w*1.4+big*1.6)*dpr;
  float tw=.55+.45*sin(time*(6.+p.w*9.)+p.w*60.);
  vA=smoothstep(0.,.35,p.z)*smoothstep(1.,.88,p.z)*mix(.5,1.,tw)*(.45+big*.9);
  vC=mix(c1,c2,fract(p.w*7.));}`;
const PFS=`#version 300 es
precision highp float;in float vA;in vec3 vC;out vec4 o;uniform float gain;
void main(){float d=length(gl_PointCoord-.5);o=vec4(vC*vA*gain*smoothstep(.5,.05,d),1.);}`;

let PR={},PPR,quadVao,emptyVao;
function sh(type,src){const s=gl.createShader(type);gl.shaderSource(s,src);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s));return s}
function link(vsSrc,fsSrc){const p=gl.createProgram();gl.attachShader(p,sh(gl.VERTEX_SHADER,vsSrc));gl.attachShader(p,sh(gl.FRAGMENT_SHADER,fsSrc));gl.bindAttribLocation(p,0,'aPos');gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(p));
  const u={},n=gl.getProgramParameter(p,gl.ACTIVE_UNIFORMS);for(let i=0;i<n;i++){const nm=gl.getActiveUniform(p,i).name;u[nm]=gl.getUniformLocation(p,nm)}return{p,u}}
function tex2d(w,h,ifmt,fmt,type,filter,data){const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,filter);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,filter);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D,0,ifmt,w,h,0,fmt,type,data||null);return t}
function fbo(w,h,ifmt=gl.RGBA16F,type=gl.HALF_FLOAT,filter=gl.LINEAR){const t=tex2d(w,h,ifmt,gl.RGBA,type,filter);
  const f=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,f);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,t,0);
  gl.viewport(0,0,w,h);gl.clearColor(0,0,0,1);gl.clear(gl.COLOR_BUFFER_BIT);return{t,f,w,h,tx:[1/w,1/h]}}
function dbl(...a){let x=fbo(...a),y=fbo(...a);return{get r(){return x},get w(){return y},swap(){[x,y]=[y,x]}}}
function size(r){const a=canvas.width/canvas.height;return a>1?[Math.round(r*a),r]:[r,Math.round(r/a)]}

let vel,dye,prs,div,crl,part,W=0,Hh=0,dpr=1;
function resize(){
  dpr=Math.min(devicePixelRatio||1,2);const w=Math.round(innerWidth*dpr),h=Math.round(innerHeight*dpr);
  if(w===W&&h===Hh)return;W=canvas.width=w;Hh=canvas.height=h;
  const[sw,shh]=size(P.simRes),[dw,dh]=size(P.dyeRes);
  vel=dbl(sw,shh);prs=dbl(sw,shh);div=fbo(sw,shh);crl=fbo(sw,shh);dye=dbl(dw,dh);
  if(!part)part=dbl(P.particles,P.particles,gl.RGBA32F,gl.FLOAT,gl.NEAREST);
}
let unit=0;function T(u,t){gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,t);gl.uniform1i(u,unit);unit++}
function run(pr,target,set){gl.useProgram(pr.p);unit=0;set(pr.u);
  if(target){gl.bindFramebuffer(gl.FRAMEBUFFER,target.f);gl.viewport(0,0,target.w,target.h)}else{gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.viewport(0,0,W,Hh)}
  gl.drawArrays(gl.TRIANGLE_STRIP,0,4)}

function splat(x,y,dx,dy,col,rad){const a=W/Hh;
  run(PR.splat,vel.w,u=>{gl.uniform2fv(u.texelSize,vel.r.tx);T(u.uTarget,vel.r.t);gl.uniform1f(u.aspect,a);gl.uniform2f(u.point,x,y);gl.uniform3f(u.color,dx,dy,0);gl.uniform1f(u.radius,rad)});vel.swap();
  run(PR.splat,dye.w,u=>{gl.uniform2fv(u.texelSize,dye.r.tx);T(u.uTarget,dye.r.t);gl.uniform1f(u.aspect,a);gl.uniform2f(u.point,x,y);gl.uniform3fv(u.color,col);gl.uniform1f(u.radius,rad*1.4)});dye.swap();
}
function step(dt){const s=vel.r.tx;
  run(PR.curl,crl,u=>{gl.uniform2fv(u.texelSize,s);T(u.uVelocity,vel.r.t)});
  run(PR.vorticity,vel.w,u=>{gl.uniform2fv(u.texelSize,s);T(u.uVelocity,vel.r.t);T(u.uCurl,crl.t);gl.uniform1f(u.curl,P.curl);gl.uniform1f(u.dt,dt)});vel.swap();
  run(PR.divergence,div,u=>{gl.uniform2fv(u.texelSize,s);T(u.uVelocity,vel.r.t)});
  run(PR.clear,prs.w,u=>{gl.uniform2fv(u.texelSize,s);T(u.uTexture,prs.r.t);gl.uniform1f(u.value,.8)});prs.swap();
  for(let i=0;i<P.pressureIters;i++){run(PR.pressure,prs.w,u=>{gl.uniform2fv(u.texelSize,s);T(u.uPressure,prs.r.t);T(u.uDivergence,div.t)});prs.swap()}
  run(PR.gradient,vel.w,u=>{gl.uniform2fv(u.texelSize,s);T(u.uPressure,prs.r.t);T(u.uVelocity,vel.r.t)});vel.swap();
  run(PR.advect,vel.w,u=>{gl.uniform2fv(u.texelSize,s);gl.uniform2fv(u.simTexel,s);T(u.uVelocity,vel.r.t);T(u.uSource,vel.r.t);gl.uniform1f(u.dt,dt);gl.uniform1f(u.dissipation,P.velDiss);gl.uniform1f(u.fade,0)});vel.swap();
  run(PR.advect,dye.w,u=>{gl.uniform2fv(u.texelSize,dye.r.tx);gl.uniform2fv(u.simTexel,s);T(u.uVelocity,vel.r.t);T(u.uSource,dye.r.t);gl.uniform1f(u.dt,dt);gl.uniform1f(u.dissipation,P.dyeDiss);gl.uniform1f(u.fade,.015)});dye.swap();
}

/* ---------- pointer ---------- */
const ptr={x:.5,y:.5,px:.5,py:.5,ex:.5,ey:.5,active:false,moved:false,last:0,calm:1};
const READ=opts.calmSelector||'p';
function onMove(cx,cy){const x=cx/innerWidth,y=1-cy/innerHeight;
  if(!ptr.active){ptr.px=ptr.ex=x;ptr.py=ptr.ey=y;ptr.active=true}
  ptr.x=x;ptr.y=y;ptr.moved=true;ptr.last=performance.now();
  const el=document.elementFromPoint(cx,cy);ptr.calmTarget=el&&el.closest(READ)?P.readCalm:1}
const onPtr=e=>onMove(e.clientX,e.clientY);
addEventListener('pointermove',onPtr);

/* idle demo until the visitor moves */
const demo={on:opts.idleDemo!==false,x:null,y:null};
function demoPos(t){const s=t*.00035;return[.5+Math.sin(s*1.6)*.3+Math.sin(s*3.3)*.05,.55+Math.sin(s*2.2+1.)*.2]}

let last=performance.now(),emitNow=0;
function frame(now){
  const dt=Math.min((now-last)/1000,1/30);last=now;resize();
  const a=W/Hh,C=STYLE;
  ptr.calm+=((ptr.calmTarget??1)-ptr.calm)*.08;
  // pointer (or demo) → stir the air + inject smoke
  let sx=null,sy=null,dx=0,dy=0;
  if(ptr.active&&now-ptr.last<5000)demo.on=false;
  if(demo.on){const[x,y]=demoPos(now);if(demo.x===null){demo.x=x;demo.y=y}dx=x-demo.x;dy=y-demo.y;sx=x;sy=y;demo.x=x;demo.y=y;ptr.ex=x;ptr.ey=y}
  else if(ptr.moved){dx=ptr.x-ptr.px;dy=ptr.y-ptr.py;sx=ptr.x;sy=ptr.y;ptr.px=ptr.x;ptr.py=ptr.y;ptr.moved=false}
  const sp=Math.hypot(dx*a,dy);
  let px0=ptr.ex,py0=ptr.ey;
  if(sx!==null&&sp>1e-5){
    const n=Math.min(8,Math.ceil(sp/.02)||1),k0=ptr.calm;
    for(let i=1;i<=n;i++){const k=i/n,x=sx-dx+dx*k,y=sy-dy+dy*k,m=Math.random();
      const col=C.a.map((v,j)=>(v+(C.b[j]-v)*m)*Math.min(.42,.07+sp*4.6)*k0/Math.sqrt(n));
      splat(x,y,dx*P.force/n,dy*P.force/n,col,P.radius*(1+Math.min(sp*18,1.5)))}
    ptr.ex=sx;ptr.ey=sy;
  }
  // dust emission follows speed, softer over text
  const target=sx!==null?Math.min(.09,sp/Math.max(dt,1e-3)*.06)*ptr.calm:0;emitNow+=(target-emitNow)*.35;   // per-second speed: same look at any frame rate
  step(dt);
  run(PR.particles,part.w,u=>{gl.uniform2fv(u.texelSize,part.r.tx);T(u.uP,part.r.t);T(u.uVel,vel.r.t);gl.uniform2f(u.a,px0,py0);gl.uniform2f(u.b,ptr.ex,ptr.ey);
    gl.uniform2fv(u.simTexel,vel.r.tx);gl.uniform1f(u.emit,emitNow);gl.uniform1f(u.dt,dt);gl.uniform1f(u.time,(now/1000)%1000);gl.uniform1f(u.aspect,a)});part.swap();
  run(PR.display,null,u=>{gl.uniform2fv(u.texelSize,dye.r.tx);T(u.uDye,dye.r.t);gl.uniform1f(u.gain,P.smoke);gl.uniform2fv(u.dyeTexel,dye.r.tx);gl.uniform1f(u.time,now/1000);gl.uniform2f(u.res,W,Hh)});
  // dust on top, additive
  gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE);gl.useProgram(PPR.p);gl.bindVertexArray(emptyVao);unit=0;
  T(PPR.u.uP,part.r.t);gl.uniform1f(PPR.u.side,P.particles);gl.uniform1f(PPR.u.dpr,dpr);gl.uniform1f(PPR.u.time,now/1000);
  gl.uniform3fv(PPR.u.c1,C.dust);gl.uniform3fv(PPR.u.c2,C.b);gl.uniform1f(PPR.u.gain,P.spark);
  gl.drawArrays(gl.POINTS,0,P.particles*P.particles);gl.bindVertexArray(quadVao);gl.disable(gl.BLEND);
  if(!opts.manual&&alive)raf=requestAnimationFrame(frame);
}

if(!OK)return null;
for(const k in FS)PR[k]=link(VS,FS[k]);PPR=link(PVS,PFS);
quadVao=gl.createVertexArray();gl.bindVertexArray(quadVao);gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
emptyVao=gl.createVertexArray();gl.bindVertexArray(quadVao);
resize();addEventListener('resize',resize);
let alive=true,raf=0;
if(!opts.manual)raf=requestAnimationFrame(frame);

return{
  setStyle(name){STYLE=resolve(name);styleName=name;return STYLE},
  get style(){return styleName},
  params:P,
  pointer:onMove,                       // feed a position by hand (e.g. for recordings)
  frame(ms){last=ms-1000/60;frame(ms)}, // step one frame by hand when opts.manual is true
  destroy(){alive=false;cancelAnimationFrame(raf);removeEventListener('pointermove',onPtr);removeEventListener('resize',resize)}
};
};
/* Styles. Add a new one here and it appears everywhere.
   a, b   — two smoke colours (each puff is a random mix of the two), RGB 0–1
   dust   — main dust colour (the rest of the dust uses b)
   accent — UI accent colour that pairs with the style (hex)
   Any key from DEFAULTS can be overridden per style (e.g. curl, smoke).  */
EmberFX.STYLES={
  ember:{name:'Ember',accent:'#ff6a3d',a:[.55,.05,.06],b:[1.,.36,.12],dust:[1.,.62,.38]},
  ion:  {name:'Ion',  accent:'#58b6ff',a:[.04,.1,.55], b:[.15,.62,1.],dust:[.7,.9,1.]},
  aurum:{name:'Aurum',accent:'#f3c063',a:[.42,.2,.03], b:[1.,.7,.25], dust:[1.,.88,.58]}
};
window.EmberFX=EmberFX;
})();
