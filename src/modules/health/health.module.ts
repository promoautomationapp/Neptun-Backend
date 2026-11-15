import {
  Module,
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Database } from "../../database/database";
import { Public } from "../auth/auth.guard";
@Controller()
export class HealthController {
  private readiness?: {
    promise: Promise<{ status: "ready" }>;
    settled: boolean;
    expiresAt: number;
  };
  constructor(@Inject(Database) private readonly db: Database) {}
  @Get("health") @Public() health() {
    return { status: "ok" };
  }
  @Get("ready") @Public() ready(): Promise<{ status: "ready" }> {
    const cached = this.readiness;
    if (cached && (!cached.settled || cached.expiresAt > Date.now()))
      return cached.promise;
    // Prove database access once before admitting traffic. Render calls this
    // endpoint continuously, so successful probes must then report process
    // readiness without keeping an otherwise idle Neon database awake. Real
    // application requests still report database failures normally.
    const entry = {
      promise: undefined as unknown as Promise<{ status: "ready" }>,
      settled: false,
      expiresAt: 0,
    };
    entry.promise = this.db.query("SELECT 1").then(
      () => {
        entry.settled = true;
        entry.expiresAt = Number.POSITIVE_INFINITY;
        return { status: "ready" as const };
      },
      () => {
        entry.settled = true;
        entry.expiresAt = Date.now() + 1000;
        throw new ServiceUnavailableException("Database is not ready.");
      },
    );
    this.readiness = entry;
    return entry.promise;
  }
}
@Module({ controllers: [HealthController] })
export class HealthModule {}
