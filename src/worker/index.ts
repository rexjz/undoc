import { getAgentByName } from "agents";
import type { Env } from "./env.ts";
import { handle } from "./platform.ts";
import { sweep, type SendToSpace } from "./cleanup.ts";
import { SpaceDO } from "./space.ts";
import { mcp, backup } from "./extensions/index.ts";

export { SpaceDO };

function dispatcher(env: Env): SendToSpace {
  return async (id, request) => {
    const namespace = env.SPACE_DO as DurableObjectNamespace<SpaceDO>;
    const agent = await getAgentByName(namespace, id);
    return agent.fetch(request);
  };
}

export default {
  fetch(request, env) {
    if (new URL(request.url).pathname === "/api/mcp") {
      return mcp(request, env, dispatcher(env));
    }
    return handle(request, env, dispatcher(env));
  },
  async scheduled(_event, env) {
    const send = dispatcher(env);
    await Promise.all([sweep(env, send), backup(env, send)]);
  },
} satisfies ExportedHandler<Env>;
