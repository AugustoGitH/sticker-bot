import { ProviderPool } from '../main.ts';

let defaultPool: ProviderPool | undefined;

export const providerPool = (): ProviderPool => (defaultPool ??= new ProviderPool());
