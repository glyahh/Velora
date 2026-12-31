export function prepareScene(canvas, cycle) {
  const gl = canvas.getContext("webgl2", {
    antialias: false,
    preserveDrawingBuffer: true,
    alpha: false,
  });
  if (!gl) return null;
  const vs = `#version 300 es
 out vec2 st;
 void main(){
 vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);
 gl_Position=vec4(p,0.,1.);
 st=vec2(p.y*1.77777778,p.x)*-.5;
 }`;
  const frag = `#version 300 es
 precision highp float;
 in vec2 st;
 out vec4 color;
 uniform sampler2D src;
 uniform float time; uniform vec2 state; uniform float opening;
 const float tau=6.28318530718;
 vec3 sampleAt(vec2 q){return textureLod(src,vec2(.5-q.y,.5+q.x*.5625),0.).rgb;}
 float bell(float x){return exp(-x*x);}
 float luma(vec3 a){return dot(a,vec3(.25,.6,.15));}
 float hash(vec2 x){
   vec3 b=fract(vec3(x.xyx)*vec3(.1031,.1030,.0973));b+=dot(b,b.yzx+33.33);
   return fract((b.x+b.y)*b.z);
 }
 float noise(vec2 p){
   vec2 a=floor(p),d=fract(p);d=d*d*(3.-2.*d);
   return mix(mix(hash(a),hash(a+vec2(1,0)),d.x),mix(hash(a+vec2(0,1)),hash(a+1.),d.x),d.y);
 }
 mat2 spin(float a){float x=cos(a),y=sin(a);return mat2(x,y,-y,x);}
 const vec3 blue=vec3(.38,.66,1.);
 const vec3 pearl=vec3(1.,.82,.59);
 const vec2 center=vec2(.003,-.094);
 const float shore=.024;
 // A return path through angle and time keeps the microstructure moving through the cut.
 float sparks(vec2 grid,float size,float density){
   vec2 cell=floor(grid);
   float z=hash(cell);
   if(z>density)return 0.;
   vec2 point=fract(grid)-.17-.66*vec2(hash(cell+3.),hash(cell-17.));
   float r2=dot(point,point);
   float strength=hash(cell*.356);
   float glint=.56+.44*cos(time*(2.+floor(strength*4.))+134.*z);
   float w=size*(.46+.52*strength);
   return (.16+.79*glint)*(.42+.6*strength)*(exp(-r2/(w*w))+.12*exp(-r2/(9.*w*w)));
 }
 float silts(vec2 p){
   vec2 drift=vec2(cos(time),sin(time));
   return .58*noise(p+drift*.49)+.28*noise(p*2.28+4.-drift*.65)+.14*noise(p*5.1+drift.yx);
 }
 float beacon(float side){
   return .5+.5*cos(time+side*1.65+.46*sin(2.*time));
 }
 vec3 water(vec2 uv,vec3 base){
   float y=max(0.,uv.y-shore);
   float z=1./(.133+y);
   vec2 p=vec2(uv.x*7.8,-12.)*z;
   float far=.5+.5*sin(p.y*1.28+sin(p.x*1.77-time*2.)-time*5.);
   vec2 d=vec2(cos(time),sin(time));
   float drift=noise(p*vec2(.48,.35)+d.yx*.41);
   float longWave=sin(p.y*.63+p.x*.36+3.8*drift-time*3.);
   float shortWave=sin(p.y*2.25-p.x*.64+2.*longWave-time*6.);
   float surface=.42*longWave+.23*shortWave+.24*(2.*far-1.)+.11*sin(p.y*4.+2.*p.x+2.*shortWave+time*7.);
   float chop=noise(p*vec2(4.8,3.4)+vec2(shortWave,0.)+d*.88)-.5;
   float rip=surface+.41*chop;
   float near=smoothstep(0.,.096,y);
   vec2 refractUV=uv+vec2(.018*rip+.008*chop,.0057*rip+.0035*chop)*(.38+2.25*y)*near;
   vec3 sea=sampleAt(refractUV);
   float side=sign(uv.x);
   float reflectX=abs(refractUV.x)-(.264+.23*y+.023*longWave);
   float path=bell(reflectX/(.066+.28*y));
   float wide=bell(reflectX/(.14+.54*y));
   float pulse=beacon(side);
   float glimmer=.5+.5*cos(time*2.-y*9.+side*1.2+2.8*rip);
   float slope=clamp(.51+.36*surface+chop*.63,0.,1.);
   float highlights=pow(slope,8.)*(.3+.7*glimmer);
   float crest=bell((rip-.26)/.095)*(.38+.62*far);
   vec3 sky=mix(vec3(.31,.59,1.),vec3(1.,.86,.69),.35+.5*pulse);
   sea*=vec3(.74,.855,1.00)*(.83+.19*rip+.21*pulse*wide);
   sea+=sky*path*(.074+.14*pulse+.19*glimmer+.14*rip)*exp(-y*5.2);
   sea+=sky*(.88*path+.22*wide)*(.18+.82*near)*(1.18*highlights+.19*crest)*(1.-smoothstep(.18,.405,y))*exp(-y*2.);
   float middle=bell((refractUV.x+.021*surface)/(.075+.2*y));
   sea+=blue*middle*exp(-18.*y)*(.082+.073*cos(time));
   sea+=.12*blue*wide*(.5+.5*rip)*exp(-y*4.);
   sea+=sky*bell((y-.012)/.012)*(.06+.2*path)*far;
   return mix(base,sea,smoothstep(0.,.011,y));
 }
 // Only the sky is carried around the arc. Never sample the opposite bank.
 vec3 advect(vec2 q,float phase,float stride,vec3 fixedLight){
   vec2 s=center+spin((.5-phase)*stride)*q;
   return mix(sampleAt(s),fixedLight,smoothstep(-.089,-.008,s.y));
 }
 vec3 dome(vec2 uv,vec3 base){
   vec2 q=uv-center;
   float r=length(q);
   float a=atan(q.y,q.x);
   float u=r-.238;
   float horizon=1.-smoothstep(-.017,.014,uv.y);
   float band=smoothstep(-.012,.006,u)*(1.-smoothstep(.17,.434,u));
   vec3 sky=base*vec3(.79,.89,1.04);
   float z=fract(time/tau);
   float phase=.5-.5*cos(time);
   float stride=.83-.6*smoothstep(-.018,.266,u);
   vec2 trail=q*(1.+.005*sin(63.*u+3.*a-time*2.));
   vec3 spiral=mix(advect(trail,fract(z+.5),stride,base),advect(trail,z,stride,base),phase);
   float fall=1.-smoothstep(-.13,-.024,uv.y);
   float ribbon=2.*a-time+9.*u+.29*sin(23.*u+3.*a-time);
   float beam=pow(.5+.5*cos(ribbon),3.);
   float streak=cos(3.*a-2.*time+39.*u);
   float warmth=.5+.5*sin(a*2.-time+26.*u+.4*streak);
   vec3 tint=mix(vec3(.38,.66,1.),pearl,warmth);
   vec3 disk=mix(base,spiral,.89*fall);
   float filaments=noise(vec2(184.*u+1.9*sin(a*3.-time),12.*sin(a)+2.*cos(time)));
   float fine=noise(vec2(516.*u+sin(4.*a-time*2.),25.*sin(2.*a-time)));
   float core=bell((u-.051)/.076);
   disk*=vec3(.83,.91,1.01)*(.80+.22*beam+.13*streak+.16*filaments+.1*fine);
   disk+=tint*(.16*beam+.19*pow(fine,3.)+.085*streak)*(.19+1.57*luma(disk));
   vec3 seed=mix(blue,vec3(1.,.89,.75),warmth);
   disk+=seed*(.24*beam*core+.12*filaments*core);
   float shaft=pow(.5+.5*cos(6.*a-2.*time+32.*u+filaments*1.8),9.);
   disk+=seed*shaft*core*(.09+.13*fine);
   sky=mix(sky,disk,horizon*band);
   // Several depths of suspended points in the outer disk and on the rim.
   vec2 s=spin(-.017*sin(time))*q;
   float farStar=sparks(s*72.,.064,.31)+.59*sparks(q*131.+7.,.099,.24);
   float orbit=mix(sparks(spin((.5-fract(z+.5))*.69)*q*56.,.055,.4),sparks(spin((.5-z)*.69)*q*56.,.055,.4),phase);
   float glints=mix(sparks(spin((.5-fract(z+.5))*.32)*q*114.,.101,.37),sparks(spin((.5-z)*.32)*q*114.,.101,.37),phase);
   float stream=smoothstep(-.012,.033,u)*(1.-smoothstep(.18,.41,u));
   float voidMask=1.-smoothstep(-.088,-.005,u);
   sky*=1.-.41*voidMask*horizon;
   sky+=vec3(.64,.83,1.)*horizon*(farStar*(.14+.5*smoothstep(-.02,.14,u))+.53*stream*glints);
   sky+=tint*orbit*stream*(.46+.46*beam)*horizon;
   float focus=exp(5.8*(cos(a-time+2.1)-1.));
   float glow=(.26+.46*focus+.27*beam);
   sky+=vec3(.44,.77,1.)*horizon*glow*(.5*bell((u+.002)/.011)+.135*bell((u+.008)/.045));
   sky+=mix(blue,pearl,focus)*horizon*glow*(.76*bell((u+.001)/.00168)+.24*bell((u-.005)/.0014));
   sky+=vec3(.47,.77,1.)*horizon*.14*bell((u+.028)/.036)*(.5+.5*streak);
   float baseFog=bell((uv.y-.014)/.052)*bell(uv.x/.298);
   float veil=silts(uv*vec2(7.,35.)+vec2(1.9,3.));
   sky+=vec3(.23,.48,.81)*baseFog*(.2+.23*veil+.076*cos(time))*(1.-smoothstep(.008,.023,uv.y));
   return sky;
 }
 vec3 portal(vec2 uv){
   vec3 base=sampleAt(uv);
   vec3 c=uv.y>shore?water(uv,base):dome(uv,base);
   float x=uv.x,y=uv.y;
   // Low mist grazes the coastline, then diffuses into the reflections.
   if(abs(y-shore)<.132){
     float bank=bell((abs(x)-.238)/.26);
     float cloud=silts(vec2(x*7.4,71.*y)+vec2(.74*cos(time),.26*sin(time)));
     float fog=bell((y-shore+.011*(cloud-.5))/(.009+.044*cloud));
     float haze=(.11+.38*smoothstep(.27,.82,cloud))*fog;
     c+=vec3(.34,.51,.76)*haze*(.32+.68*bank);
     float glow=beacon(sign(x));
     vec3 tint=mix(blue,pearl,glow*.76);
     float v=abs(x)-.228;
     c+=tint*(.26+.52*glow)*(.7*bell(v/.023)*bell((y-.021)/.012)+.38*bell(v/.078)*bell((y-.023)/.002)+.24*bell(v/.12)*bell((y-.017)/.055));
   }
   return c;
 }
// A pair of caustics rises from the waterline along the projected photon ring.
 vec3 ignition(vec2 p,vec3 lit){
   vec2 q=p-center;
   float radius=length(q);
   float u=radius-.238;
   float h=p.y-shore;
   float a=atan(-q.y,abs(q.x));
   float progress=mix(0.,(a+.52)/2.091,smoothstep(.08,.20,radius));
   float entry=state.x;
   float reveal=smoothstep(.01,1.92,entry);
   float forward=1.15*reveal-.025;
   float head=forward-progress;
   float linger=1.-smoothstep(1.4,1.71,entry);
   float sky=1.-smoothstep(-.018,.001,h);
   float distanceToEdge=abs(u);
   float leading=bell(head/.102)*linger* smoothstep(.12,.2,radius);
   float eclipse=1.-smoothstep(.24,.63,radius);
   float sweep=smoothstep(-.13,.15,head+.065-.72*max(0.,u));
   float settled=smoothstep(1.36,2.34,entry);
   float horizon=smoothstep(0.,.58,entry);
   float bloom=bell((entry-1.53)/.31);
   float illuminated=mix(.07+.23*exp(-distanceToEdge*19.),1.,sweep);
   float wall=mix(.44+.32*horizon,illuminated,eclipse);
   float sea=.38+.3*horizon+.32*reveal;
   float atmosphere=mix(sea,wall,sky);
   // Light mixes with the original tones only along the atmospheric edge.
   float azimuth=-1.06+.29*sin(time);
   float delta=atan(q.y,q.x)-azimuth;
   float amber=exp(5.1*(cos(delta)-1.));
   float thread=exp(18.*(cos(delta)-1.));
   vec3 pearlLight=vec3(1.,.654,.34);
   vec3 hue=mix(vec3(.35,.71,1.),pearlLight,smoothstep(-.055,.155,p.x));
   float corona=bell((u-.014)/.074);
   float ring=bell(u/.0024)+.39*bell((u-.007)/.003);
   lit*=mix(.87,1.,1.-eclipse*sky);
   lit*=mix(1.,.9,corona*sky);
   lit=mix(lit,lit*vec3(1.23,1.02,.78)+vec3(.13,.06,.002)*corona,amber*sky*eclipse);
   lit*=mix(atmosphere,1.,settled);
   float edge=bell((u+.002)/.0023)+.16*bell((u+.002)/.018);
   lit+=vec3(.27,.55,1.)*sky*edge*.64*(1.-sweep)*(1.-settled);
   lit+=sky*(leading*(.43*corona+.57*ring+.27*bell(u/.024)))*hue;
   float reach=min(forward,1.); vec2 glintPos=center+.24*vec2(cos(reach*2.091-.52),-sin(reach*2.091-.52));
   vec2 gap=vec2(abs(p.x)-abs(glintPos.x),p.y-glintPos.y);
   float rays=bell(gap.x/.083)*bell(gap.y/.00115)+.38*bell(gap.x/.0013)*bell(gap.y/.03);
   lit+=hue*(.51*rays+1.04*exp(-length(gap)*68.))*linger*sky;
   lit+=pearlLight*thread*sky*(.49*ring+.13*corona)*settled;
   float rimLight=bell((p.y+.33)/.002)*bell(p.x/.282)+.69*bell((p.y+.33)/.046)*bell(p.x/.15);
   lit+=vec3(.66,.82,1.)*rimLight*.32*bloom;
   float line=bell((p.y-.022)/.002)*bell(p.x/.405);
   float coast=bell(h/.039)*bell((abs(p.x)-.215)/.166);
   lit+=vec3(.65,.82,1.)*(.34*line+.55*coast)*bell((entry-.25)/.29);
   float reflectedCrest=bell((h-.44*smoothstep(.05,2.18,entry))/.064)*smoothstep(.002,.07,h);
   lit+=hue*reflectedCrest*(.12+.88*luma(lit))*(1.-settled);
   return lit;
 }
 void main(){
   // Match the still texture before any motion or lighting is blended in.
   if(opening<=0.){color=vec4(sampleAt(st),1.);return;}
   float settle=1.-smoothstep(.0,2.35,state.x);
   float drift=.5-.5*cos(time);
   vec2 uv=(st-vec2(0.,.024))*(1.-.016*drift-.106*settle*settle)+vec2(.003*sin(time),.024);
   if(opening<1.) uv=mix(st,uv,opening);
   vec2 shoreDelta=uv-vec2(0.,shore);
   float w=max(0.,shoreDelta.y);
   float y=st.y+.5;
   vec3 c=ignition(uv,portal(uv));
   float deep=bell((y-.74)/.31);
   float focus=state.y;
   c*=1.-focus*(.095+.25*deep);
   c*=1.-.14*smoothstep(.31,.5,w);
   float l=luma(c);
   c=mix(vec3(l),c,1.075);
   float shadow=smoothstep(.026,.24,l);
   c*=mix(.89,1.015,shadow);
   c+=c*(.024*smoothstep(.18,.65,l));
   float inner=length(uv-center)-.238;
   float gleam=bell(inner/.01)*(1.-smoothstep(-.018,.019,uv.y));
   c+=vec3(.075,.11,.14)*gleam;
   c+=vec3(.022,.055,.097)*bell((uv.y-.004)/.03)*bell(uv.x/.33);
    vec3 high=max(c-.64,vec3(0.));
   color=vec4(min(c,vec3(.64))+.34*(1.-exp(-high/.36)),1.);
   if(opening<1.) color.rgb=mix(sampleAt(uv),color.rgb,opening);
 }`;
  const program = gl.createProgram();
  for (const [type, sourceText] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, frag],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, sourceText);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  gl.linkProgram(program);
  return (source, force = false) => {
    if (!force && parallel && !gl.isContextLost() &&
        !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) return;
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const logs = (gl.getAttachedShaders(program) ?? []).map(shader => gl.getShaderInfoLog(shader));
      const message = [gl.getProgramInfoLog(program), ...logs].filter(Boolean).join("\n");
      gl.deleteProgram(program);
      throw Error(message);
    }
    gl.useProgram(program);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (let axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
    const time = gl.getUniformLocation(program, "time");
    const state = gl.getUniformLocation(program, "state");
    const opening = gl.getUniformLocation(program, "opening");
    const draw = (t, elapsed, focus, mix = 1) => {
      gl.uniform2f(state, elapsed, focus);
      gl.uniform1f(opening, mix);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform1f(time, ((t % cycle) / cycle) * Math.PI * 2);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    draw.firstFrame = () => {
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!fence) return null;
      gl.flush();
      return {
        poll() {
          const status = gl.clientWaitSync(fence, 0, 0);
          if (status === gl.TIMEOUT_EXPIRED) return "pending";
          return status === gl.WAIT_FAILED ? "failed" : "ready";
        },
        dispose: () => gl.deleteSync(fence),
      };
    };
    return draw;
  };
}
