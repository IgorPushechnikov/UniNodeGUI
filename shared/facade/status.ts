import { diffContract } from './diff.ts';
import type { Contract } from '../types/domain.ts';

export type ContractStatus = 'frozen' | 'ok' | 'stale' | 'broken';

/**
 * Статус контракта группы.
 * `frozen` перекрывает всё: замороженный контракт расхождений наружу не пускает.
 */
export function statusOf(
  declared?: Contract | null,
  derived?: Contract | null,
  options: { frozen?: boolean } = {}
): ContractStatus {
  if (options.frozen) return 'frozen';
  return diffContract(declared, derived).severity;
}
