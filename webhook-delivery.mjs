import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const blocked = new BlockList();
for (const [address,bits] of [
  ['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8], ['169.254.0.0',16],
  ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24], ['192.168.0.0',16], ['198.18.0.0',15],
  ['198.51.100.0',24], ['203.0.113.0',24], ['224.0.0.0',4], ['240.0.0.0',4],
]) blocked.addSubnet(address,bits,'ipv4');
for (const [address,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])
  blocked.addSubnet(address,bits,'ipv6');
const ipv6Global = new BlockList();
ipv6Global.addSubnet('2000::',3,'ipv6');

function publicAddress({ address, family }) {
  return family===4 ? !blocked.check(address,'ipv4') :
    family===6 && ipv6Global.check(address,'ipv6') && !blocked.check(address,'ipv6');
}

export function configureWebhookDelivery(source, demo) {
  const hosts=new Set((source ?? '').split(',').map(host=>host.trim().toLowerCase()).filter(Boolean));
  function accept(input) {
    if (typeof input!=='string' || input.trim().length>500) return null;
    let url;
    try { url=new URL(input); } catch { return null; }
    if (url.username || url.password || url.search || url.hash) return null;
    if (demo && url.protocol==='http:' && url.hostname==='127.0.0.1' && url.port) return url;
    return (url.protocol==='https:' && !url.port && !isIP(url.hostname) && hosts.has(url.hostname)) ? url : null;
  }

  async function request(endpoint, body, headers, readResponse, method = 'POST') {
    const url=accept(endpoint);
    if (!url) throw new Error('Destination is no longer authorized.');
    const signal=AbortSignal.timeout(6_000);
    return new Promise((resolve,reject)=>{
      const jsonHeaders=body === undefined ? headers :
        {'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),...headers};
      const requester=url.protocol==='https:' ? https : http;
      const options={method,headers:jsonHeaders,signal,agent:false,autoSelectFamily:false};
      if (url.protocol==='https:') options.lookup=(hostname,requestOptions,callback)=>{
        lookup(hostname,{all:true,verbatim:true}).then(addresses=>{
          if (!addresses.length || addresses.some(item=>!publicAddress(item))) {
            callback(new Error('Destination does not resolve exclusively to public addresses.'));
            return;
          }
          const selected=addresses[0];
          if (requestOptions.all) callback(null,[selected]);
          else callback(null,selected.address,selected.family);
        },callback);
      };
      const req=requester.request(url,options,res=>readResponse(res).then(resolve,reject));
      req.once('error',reject);
      req.end(body);
    });
  }

  async function deliver(endpoint, body, headers) {
    return request(endpoint, body, headers, async res => {
      res.destroy();
      return res.statusCode;
    });
  }

  async function readJSON(endpoint, body, headers, maxSize, method) {
    return request(endpoint, body, { Accept: 'application/json', ...headers }, async res => {
      const type = res.headers['content-type']?.split(';', 1)[0].trim();
      if (res.statusCode < 200 || res.statusCode >= 300 || !/^application\/(?:json|[\w.+-]+\+json)$/i.test(type ?? '')) {
        res.destroy();
        throw new Error('Expected a successful JSON response.');
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of res) {
        size += chunk.length;
        if (size > maxSize) throw new Error('JSON response exceeded ' + maxSize / 1000 + ' KB.');
        chunks.push(chunk);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }, method);
  }

  return { accept, deliver,
    lookupJSON: (endpoint, body, headers) => readJSON(endpoint, body, headers, 48_000),
    getJSON: (endpoint, maxSize) => readJSON(endpoint, undefined, {}, maxSize, 'GET'),
    available:demo || hosts.size>0 };
}
