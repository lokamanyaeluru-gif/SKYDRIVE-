// Generates build/icon.png (simple pill) without dependencies.
const fs=require('fs'),path=require('path'),zlib=require('zlib');
const W=256,H=256,raw=Buffer.alloc(H*(1+W*4));
for(let y=0;y<H;y++){raw[y*(1+W*4)]=0;for(let x=0;x<W;x++){const i=y*(1+W*4)+1+x*4;const dx=x-128,dy=y-128;const inside=(dx*dx)/11025+(dy*dy)/3600<1;raw[i]=inside?80:0;raw[i+1]=inside?200:0;raw[i+2]=inside?255:0;raw[i+3]=inside?255:0;}}
function chunk(type,data){const len=Buffer.alloc(4);len.writeUInt32BE(data.length);const body=Buffer.concat([Buffer.from(type),data]);let crc=0xffffffff;for(const b of body){crc^=b;for(let k=0;k<8;k++)crc=(crc>>>1)^(0xedb88320&-(crc&1));}const c=Buffer.alloc(4);c.writeUInt32BE((crc^0xffffffff)>>>0);return Buffer.concat([len,body,c]);}
const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(W,0);ihdr.writeUInt32BE(H,4);ihdr[8]=8;ihdr[9]=6;
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',zlib.deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
fs.mkdirSync(path.join(__dirname,'..','build'),{recursive:true});fs.writeFileSync(path.join(__dirname,'..','build','icon.png'),png);console.log('build/icon.png written');
