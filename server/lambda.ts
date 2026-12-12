// Legacy AWS adapter, kept for reproducible backend comparisons. The Cloudflare
// bundle never imports this module or the AWS SDK.
import { createRoutingGuard } from './guard';
import { createDynamoGuardStore } from './guard-store';
import { createRoutingHandler, type RoutingHandlerDependencies } from './routing-http';
export { ALLOWED_ORIGIN, type FunctionUrlEvent, type LambdaContext } from './routing-http';
export const PARAMETER_NAME = '/great-circle/production/ors-api-key';
export function createLambdaHandler(dependencies: Omit<RoutingHandlerDependencies, 'guard'> & Partial<Pick<RoutingHandlerDependencies, 'guard'>>) {
 return createRoutingHandler({ ...dependencies, guard: dependencies.guard ?? createRoutingGuard(createDynamoGuardStore()) });
}

// Only the invoked production handler can read this fixed parameter. Tests inject
// loadSecret and never invoke this source. No local Keychain or fallback env key.
async function loadProductionSecret(signal: AbortSignal): Promise<string> {
 const { SSMClient, GetParameterCommand } = await import('@aws-sdk/client-ssm');
 const client = new SSMClient({ region: 'us-east-1', maxAttempts: 1 });
 try {
  const result = await client.send(new GetParameterCommand({ Name: PARAMETER_NAME, WithDecryption: true }), { abortSignal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) });
  if (result.Parameter?.Type !== 'SecureString' || !result.Parameter.Value) throw new Error('Unavailable');
  return result.Parameter.Value;
 } finally { client.destroy(); }
}
export const handler = createLambdaHandler({ loadSecret: loadProductionSecret });
