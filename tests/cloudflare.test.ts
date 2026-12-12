import { expect, test } from 'vitest';
import worker from '../server/cloudflare';
const env={ ROUTING_ENABLED:'true', ROUTING_COORDINATOR:{idFromName:()=>undefined,get:()=>{throw new Error('Do not reach the quota object');}} };
const request=(headers: Record<string,string>, body='{}')=>new Request('https://great-circle-routing.example.workers.dev/api/loop',{method:'POST',headers,body});
test('never uses client-selected generic forwarding headers as a routing identity', async()=>{
 const r=await worker.fetch(request({Origin:'https://stethem.com','Content-Type':'application/json','X-Forwarded-For':'192.0.2.12','X-Real-IP':'192.0.2.12'}),env);
 expect(r.status).toBe(503);
 expect((await r.json()).message).toBe('Routing client could not be verified.');
});
test('the public Worker applies its byte cap before forwarding to the quota object',async()=>{
 const r=await worker.fetch(request({Origin:'https://stethem.com','Content-Type':'application/json','CF-Connecting-IP':'192.0.2.12'},'é'.repeat(8200)),env);
 expect(r.status).toBe(413);
});
