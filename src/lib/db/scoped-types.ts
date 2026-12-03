// Static type of the company-scoped Prisma client (multi-company phase 2, typing plan in the phase-1 report).
//
// Runtime: src/lib/db/scoped-prisma.ts stamps `companyId` on every create (top level and nested) and
// refuses another company's id. Types: on the scoped client, tenant-model write inputs (`data`, upsert
// `create`/`update`) do not contain `companyId` or the `company` relation at any depth, so app code needs
// no `companyId` even though the column has no default any more. The unscoped client keeps Prisma's own
// types, where `companyId` is required: seeds, scripts and signup must pass it explicitly.
import type { Prisma, PrismaClient } from "@prisma/client";

type GlobalModel = "Company" | "Role";
type TenantDelegateKey = Uncapitalize<Exclude<Prisma.ModelName, GlobalModel>>;

type Leaf = string | number | boolean | bigint | symbol | null | undefined | Date | Uint8Array | Prisma.Decimal | Prisma.DecimalJsLike;

/**
 * Removes `companyId` and `company` keys from a write input, down to nested creates (data -> relation ->
 * create -> row -> ...). Depth-limited to keep the compiler fast; deeper levels keep Prisma's own type.
 */
type Prev = [never, 0, 1, 2, 3, 4, 5, 6, 7];
export type WithoutCompany<T, D extends number = 7> = [D] extends [never]
  ? T
  : T extends Leaf
    ? T
    : T extends ReadonlyArray<infer U>
      ? Array<WithoutCompany<U, Prev[D]>>
      : T extends object
        ? { [K in keyof T as K extends "companyId" | "company" ? never : K]: WithoutCompany<T[K], Prev[D]> }
        : T;

/** A tenant-model write input as the scoped client takes it (no companyId / company at any depth). */
export type ScopedInput<T> = WithoutCompany<T>;

type WriteKeys = "data" | "create" | "update";
type ScopedArgs<A> = { [K in keyof A]: K extends WriteKeys ? WithoutCompany<A[K]> : A[K] };

type ScopedOp = "create" | "createMany" | "createManyAndReturn" | "upsert" | "update";

export type ScopedDelegate<D> = Omit<D, ScopedOp> & {
  create<A extends ScopedArgs<Prisma.Args<D, "create">>>(
    args: Prisma.Exact<A, ScopedArgs<Prisma.Args<D, "create">>>
  ): Prisma.PrismaPromise<Prisma.Result<D, A, "create">>;
  createMany<A extends ScopedArgs<Prisma.Args<D, "createMany">>>(
    args: Prisma.Exact<A, ScopedArgs<Prisma.Args<D, "createMany">>>
  ): Prisma.PrismaPromise<Prisma.BatchPayload>;
  createManyAndReturn<A extends ScopedArgs<Prisma.Args<D, "createManyAndReturn">>>(
    args: Prisma.Exact<A, ScopedArgs<Prisma.Args<D, "createManyAndReturn">>>
  ): Prisma.PrismaPromise<Prisma.Result<D, A, "createManyAndReturn">>;
  upsert<A extends ScopedArgs<Prisma.Args<D, "upsert">>>(
    args: Prisma.Exact<A, ScopedArgs<Prisma.Args<D, "upsert">>>
  ): Prisma.PrismaPromise<Prisma.Result<D, A, "upsert">>;
  update<A extends ScopedArgs<Prisma.Args<D, "update">>>(
    args: Prisma.Exact<A, ScopedArgs<Prisma.Args<D, "update">>>
  ): Prisma.PrismaPromise<Prisma.Result<D, A, "update">>;
};

type ScopedModels<C> = { [K in keyof C]: K extends TenantDelegateKey ? ScopedDelegate<C[K]> : C[K] };

export type ScopedTransactionClient = ScopedModels<Prisma.TransactionClient>;

type UnwrapTuple<T extends readonly unknown[]> = { [K in keyof T]: Awaited<T[K]> };

export type ScopedPrismaClient = Omit<ScopedModels<PrismaClient>, "$transaction" | "$extends"> & {
  $transaction<P extends Prisma.PrismaPromise<unknown>[]>(
    arg: [...P],
    options?: { isolationLevel?: Prisma.TransactionIsolationLevel }
  ): Promise<UnwrapTuple<P>>;
  $transaction<R>(
    fn: (tx: ScopedTransactionClient) => Promise<R>,
    options?: { maxWait?: number; timeout?: number; isolationLevel?: Prisma.TransactionIsolationLevel }
  ): Promise<R>;
};

/** Either the scoped client or its interactive-transaction client (helper parameters). */
export type ScopedDb = ScopedPrismaClient | ScopedTransactionClient;
