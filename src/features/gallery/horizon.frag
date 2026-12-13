#version 300 es
precision highp float;
uniform vec2 size;
uniform float time, proximity, travel, radius, center;
out vec4 outputColor;

float ease(float p) { return smoothstep(0.,1.,p); }
float sq(float x) { return x*x; }
float hash(vec2 p) {
  vec3 v=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
  v+=dot(v,v.yzx+33.33);
  return fract((v.x+v.y)*v.z);
}
float noise(vec2 p) {
  vec2 a=floor(p), f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(a),hash(a+vec2(1,0)),f.x),
    mix(hash(a+vec2(0,1)),hash(a+1.),f.x),f.y);
}
float haze(float x,float y) {
  vec2 p=vec2(x,y);
  return .49*noise(p)+.28*noise(p*2.3)+.14*noise(p*5.)+.09*noise(p*12.);
}
float disk(float r,float angle,float t) {
  if(r<1.24||r>8.5) return 0.;
  float a=angle*.159155+1.25*log(r)+.33*t/pow(r,1.43);
  float v=.46*log(r/1.24);
  float u=v*21.+1.1*noise(vec2(a*8.,v*20.))+.19*noise(vec2(a*32.,v*53.));
  float n=.41*noise(vec2(a*4.,u))+.29*noise(vec2(a*16.,u*3.))+
    .15*noise(vec2(a*32.,u*8.))+.1*noise(vec2(a*64.,u*17.))+.05*noise(vec2(a*128.,u*34.));
  return (.07+pow(n,3.7)*9.)*ease((r-1.24)/.28)*ease((8.5-r)/4.)*
    pow(1.73/r,1.45)*(1.+.36*sin(29.*r+.65*sin(2.*angle+t)));
}
void main() {
  vec2 uv=vec2(gl_FragCoord.x/size.x,1.-gl_FragCoord.y/size.y);
  float t=time+1.795*travel;
  float dt=(time+.45*(1.-exp(-travel*5.38)))*.73;
  float rush=ease(travel/.73), wind=ease(travel/.55);
  float roll=.105+.043*cos(.96*time)-.095*proximity;
  float tilt=.109+.025*sin(time*1.5)+proximity*.052;
  vec2 point=(uv-vec2(.5,mix(center,.475,ease(travel/.58))))*size;
  point=mat2(cos(roll),-sin(roll),sin(roll),cos(roll))*point;
  point/=radius*(87.+5.*sin(.8*time)+10.*proximity)*exp(2.08*rush);
  float x=point.x,y=point.y;
  float n=haze(x*.74-t*.37+4.,y*2.85+5.+t*.075);
  float smoke=haze(x*1.18+11.-t*.4,y*7.6+.65*n);
  float line=noise(vec2(x*1.9-t*1.4,y*66.));
  float warp=ease((length(point)-.96)/1.39)*(1.-.79*wind);
  x+=warp*((n-.5)*1.5+(smoke-.5)*.88+(line-.5)*.34);
  y+=warp*(.15*(n-.5)+.026*(line-.5));
  float r=length(vec2(x,y))+.00001,z=y/tilt;
  float projected=length(vec2(x,z)),ang=atan(z,x);
  float bent=projected*(1.-.97/(r*r));
  float back=y<0.?disk(bent,ang,dt)*ease(-y*15.):.44*disk(bent*2.85+1.06,-ang,dt);
  back*=ease((r-1.)/.035);
  float front=disk(projected,ang,dt)*(1.-ease(-y*15.));
  float gap=abs(r-1.+.036*(smoke-.5));
  float ring=1.21*exp(-gap*123.)+.3*exp(-gap*23.)+.054*exp(-gap*6.);
  float v=(back*1.12+front*1.34)*(1.-.64*x/r)+ring*(1.06+.88*sin(atan(y,x)*2.+dt))+
    .07*exp(-gap*3.8)+.1*exp(-abs(y)*4.1-abs(x)*.41)+.08*exp(-abs(y)*38.-abs(x)*.9);
  float strand=haze(x*.53-dt*1.65,y*21.+smoke*.86);
  float ink=clamp((1.4-r)*8.+1.3,0.,1.)+2.85*exp(-x*x*.15-y*y*2.18)+1.92*exp(-sq(x+1.3)*.2-sq(y+.82)*4.);
  float body=ease(ink+(n-.58)*1.88+(smoke-.57)*1.46+(strand-.53)*.43-.42);
  float spark=exp(-sq(y-.39)*21.-sq(x-1.32)*.42)+.46*exp(-sq(y+.61)*180.-sq(x+.34)*.21);
  v+=spark*(.54+3.6*pow(strand,3.))*ease((r-.79)/.52);
  v*=(1.+.84*wind+.42*proximity)*.58*(1.-.86*wind);
  body=max(max(body,wind*.98),max(ease(v*2.55)*.97,(1.-ease((r-1.51)/1.19))*.83));
  v*=(.08+.92*body)*(1.-ease((rush-.35)/.58)*ease((1.03-r)/.17));
  float cloud=haze(uv.x*4.,uv.y*6.);
  float sky=ease((uv.y-.05)*1.56+.12*(cloud-.5)+.08*(uv.x-.5));
  float grain=((hash(gl_FragCoord.xy)-.5)*19.+(hash(gl_FragCoord.xy+floor(t*6.))-.5)*6.+15.*(cloud-.5))*(1.-body*.7);
  vec3 film=mix(vec3(105,145,179),vec3(224,174,170),sky);
  film.r+=64.*exp(-sq(y-.65)*3.-sq(x-1.2)*.33);
  film*=1.-.29*(sq(uv.x-.51)+sq(uv.y-.48));
  float glow=1.-exp(-v*2.24);
  vec3 light=vec3(glow*249.,222.*(1.-exp(-v*v*.13)),29.*glow+167.*(1.-exp(-v*v*.068)));
  outputColor=vec4((mix(film,vec3(10,10,15),body)+grain+light)/255.,1.);
}
