import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { z } from "zod";
import { Public } from "../auth/auth.guard";
import type { AuthenticatedRequest } from "../auth/domain/actor";
import { workspaceAccessSchema } from "../auth/domain/workspace-access";
import { IdentityService } from "./identity.service";
import { verifiedClientIp } from "../../security/edge-proxy";
const email = z.string().trim().toLowerCase().pipe(z.email());
const username = z
  .string()
  .trim()
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}$/,
    "Use 3–32 letters, numbers, dots, underscores, or hyphens. Start with a letter or number.",
  )
  .toLowerCase();
const name = z.string().trim().min(1).max(120);
const role = z.enum(["staff", "pm", "admin"]);
const token = z.string().min(20).max(256);
const code = z.string().regex(/^\d{6}$/, "Enter the six-digit code.");
const password = z.string().min(12, "Use at least 12 characters.").max(512);
const tokenBody = z.object({ token });
@Controller("api/team")
export class UsersController {
  constructor(
    @Inject(IdentityService) private readonly identity: IdentityService,
  ) {}
  @Get("users") list(@Req() req: AuthenticatedRequest) {
    return this.identity.list(req.actor);
  }
  @Post("users/invite") invite(
    @Req() req: AuthenticatedRequest,
    @Body() body: unknown,
  ) {
    return this.identity.invite(
      req.actor,
      z
        .object({
          email,
          username: username.optional(),
          name,
          role,
          access: workspaceAccessSchema.nullable().optional(),
        })
        .strict()
        .parse(body),
    );
  }
  @Patch("users/:id") update(
    @Req() req: AuthenticatedRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.identity.update(
      req.actor,
      z.uuid().parse(id),
      z
        .object({
          name: name.optional(),
          username: username.optional(),
          role: role.optional(),
          status: z.enum(["active", "disabled"]).optional(),
          access: workspaceAccessSchema.nullable().optional(),
        })
        .strict()
        .refine((x) => Object.keys(x).length > 0, "Provide a change.")
        .parse(body),
    );
  }
  @Post("users/:id/resend-invite") resend(
    @Req() req: AuthenticatedRequest,
    @Param("id") id: string,
  ) {
    return this.identity.resend(req.actor, z.uuid().parse(id));
  }
  @Get("account-token") @Public() inspect(
    @Req() req: Request,
    @Query("token") value: string,
  ) {
    return this.identity.inspectToken(
      token.parse(value),
      verifiedClientIp(req) ?? "local",
    );
  }
  @Post("accept-invitation") @Public() accept(
    @Req() req: Request,
    @Body() body: unknown,
  ) {
    const input = z
      .object({ token, username: username.optional(), password })
      .strict()
      .parse(body);
    return this.identity.acceptInvitation(
      input.token,
      input.password,
      verifiedClientIp(req) ?? "local",
      input.username,
    );
  }
  @Post("request-invitation-code") @Public() invitationCode(
    @Req() req: Request,
    @Body() body: unknown,
  ) {
    return this.identity.requestInvitationCode(
      tokenBody.parse(body).token,
      verifiedClientIp(req) ?? "local",
    );
  }
  @Post("verify-invitation") @Public() verify(
    @Req() req: Request,
    @Body() body: unknown,
  ) {
    const input = z.object({ token, code }).strict().parse(body);
    return this.identity.verifyInvitation(
      input.token,
      input.code,
      verifiedClientIp(req) ?? "local",
    );
  }
  @Post("forgot-password") @Public() forgot(
    @Req() req: Request,
    @Body() body: unknown,
  ) {
    return this.identity.forgot(
      z.object({ email }).strict().parse(body).email,
      verifiedClientIp(req) ?? "local",
    );
  }
  @Post("request-reset-code") @Public() resetCode(
    @Req() req: Request,
    @Body() body: unknown,
  ) {
    return this.identity.requestResetCode(
      tokenBody.parse(body).token,
      verifiedClientIp(req) ?? "local",
    );
  }
  @Post("reset-password") @Public() reset(
    @Req() req: Request,
    @Body() body: unknown,
  ) {
    const input = z.object({ token, code, password }).strict().parse(body);
    return this.identity.reset(
      input.token,
      input.code,
      input.password,
      verifiedClientIp(req) ?? "local",
    );
  }
}
