// Export only the entrypoints Cloudflare should discover on version upload.
import { DurableObject } from 'cloudflare:workers';
import worker, { RoutingCoordinator as RoutingCore } from './cloudflare.ts';

export class RoutingCoordinator extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.core = new RoutingCore(ctx, env);
  }
  fetch(request) { return this.core.fetch(request); }
  alarm() { return this.core.alarm(); }
}
export default worker;
