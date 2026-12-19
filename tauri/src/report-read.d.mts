export const reportReadMessages: Readonly<{
  blocked_source: string;
  source_error: string;
  different_measure: string;
  unverified_scope: string;
  different_period: string;
  partial_total: string;
}>;
export function reportReadProblem(
  question: string,
  text: string,
  cards?: unknown,
): keyof typeof reportReadMessages | undefined;
