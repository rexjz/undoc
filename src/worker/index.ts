import { getAgentByName } from "agents";
import type { Env } from "./env.ts";
import { handle } from "./platform.ts";
import { sweep, type SendToSpace } from "./cleanup.ts";
import { SpaceDO } from "./space.ts";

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
    return handle(request, env, dispatcher(env));
  },
  scheduled(_event, env) {
    return sweep(env, dispatcher(env));
  },
} satisfies ExportedHandler<Env>;
