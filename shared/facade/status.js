import { diffContract } from './diff.js';

/**
 * Статус контракта группы.
 * `frozen` перекрывает всё: замороженный контракт расхождений наружу не пускает.
 */
export function statusOf(declared, derived, options = {}) {
  if (options.frozen) return 'frozen';
  return diffContract(declared, derived).severity;
}
