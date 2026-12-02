const PLACEHOLDER = /^\$\{(\w+)\}$/;
const BEARER = /^Bearer \$\{(\w+)\}$/;

type Server = Record<string, unknown>;
type StringMap = Record<string, string>;

const isPassedThrough = ([name, value]: [string, string]): boolean => PLACEHOLDER.exec(value)?.[1] === name;

/**
 * Codex rejects unknown fields (`type`) and does not expand `${NAME}`: variables are passed through
 * with `env_vars` and tokens read from `bearer_token_env_var`.
 */
export function toCodexServer(server: Server): Server {
  const { type: _type, env, headers, ...rest } = server as Server & { type?: string; env?: StringMap; headers?: StringMap };
  const variables = Object.entries(env ?? {});
  const passedThrough = variables.filter(isPassedThrough).map(([name]) => name);
  const literalEnv = variables.filter((variable) => !isPassedThrough(variable));
  const token = BEARER.exec(headers?.Authorization ?? '')?.[1];
  const otherHeaders = Object.entries(headers ?? {}).filter(([name]) => !token || name !== 'Authorization');
  return {
    ...rest,
    ...(literalEnv.length > 0 ? { env: Object.fromEntries(literalEnv) } : {}),
    ...(passedThrough.length > 0 ? { env_vars: passedThrough } : {}),
    ...(token ? { bearer_token_env_var: token } : {}),
    ...(otherHeaders.length > 0 ? { http_headers: Object.fromEntries(otherHeaders) } : {}),
  };
}
