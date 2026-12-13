import { z } from "zod";
import * as dto from "../src/contracts/dto";
import { businessRoutes, CONTRACT_VERSION, SessionDataSchema, SessionRequestSchema, apiResponseSchema } from "../src/contracts/api";
import { ModelOutputSchema } from "../src/contracts/model";

function toSchema(schema: z.ZodType) {
  return z.toJSONSchema(schema, { target: "draft-2020-12", reused: "ref" });
}

const types = Object.fromEntries(
  Object.entries(dto).map(([name, schema]) => [name.replace(/Schema$/, ""), toSchema(schema)]),
);
const routes = Object.fromEntries(Object.entries(businessRoutes).map(([name, route]) => [
  name, Object.fromEntries(Object.entries(route).map(([field, value]) => [
    field, typeof value === "string" ? value : toSchema(value),
  ])),
]));
const session = { request: toSchema(SessionRequestSchema), response: toSchema(apiResponseSchema(SessionDataSchema)) };
process.stdout.write(JSON.stringify({ version: CONTRACT_VERSION, types, routes, session, model: toSchema(ModelOutputSchema) }, null, 2) + "\n");
