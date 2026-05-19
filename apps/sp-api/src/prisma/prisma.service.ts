import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  // Exposed so callers can bypass the Prisma Wasm engine for operations that
  // cause unbounded plan cache growth (e.g. upserts with String[] fields).
  readonly pool: Pool;

  constructor() {
    const connectionString = process.env.DATABASE_URL;

    if (!connectionString) {
      throw new Error('DATABASE_URL is not set');
    }

    // Pass an explicit Pool rather than a bare connectionString so we control
    // connection limits. Without this, @prisma/adapter-pg creates an unbounded
    // pool whose per-connection prepared-statement cache grows indefinitely
    // under high-frequency interval queries (handleMetadataBackfill, 10s).
    const pool = new Pool({
      connectionString,
      max: parseInt(process.env.DATABASE_POOL_MAX ?? '5', 10),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });

    const adapter = new PrismaPg(pool);

    super({ adapter });
    this.pool = pool;
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
