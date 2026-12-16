'use strict';
const fs = require('fs'); const path = require('path');
function audit(root, event){
  try{
    const dir = path.join(root, 'logs'); fs.mkdirSync(dir, {recursive:true});
    fs.appendFileSync(path.join(dir,'audit.log'), JSON.stringify({ts:new Date().toISOString(), ...event})+'\n');
  }catch(e){ /* audit must never crash the agent */ }
}
module.exports = { audit };
