import { create, createRegistry } from "@bufbuild/protobuf";
import { createValidator } from "@bufbuild/protovalidate";
import { file_checknet_spam } from "./gen/checknet/spam_pb.js";
import { CreateCommentRequestSchema } from "./gen/blog_pb.js";

const validator = createValidator({ registry: createRegistry(file_checknet_spam) });

for (const text of ["Are we still on for lunch tomorrow?", "FREE prize! Call 0900123456 now to claim"]) {
  const result = validator.validate(CreateCommentRequestSchema, create(CreateCommentRequestSchema, { text }));
  if (result.kind === "error") throw result.error;
  console.log(result.kind === "valid" ? "published:" : `held for review (${result.violations[0].message}):`, text);
}
