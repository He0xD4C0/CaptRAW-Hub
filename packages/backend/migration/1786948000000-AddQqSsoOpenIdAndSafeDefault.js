/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class AddQqSsoOpenIdAndSafeDefault1786948000000 {
    async up(queryRunner) {
        // Native SSO must be opt-in until the mobile credential pair is set.
        await queryRunner.query(`ALTER TABLE "meta" ALTER COLUMN "enableQqSso" SET DEFAULT false`);
        await queryRunner.query(`UPDATE "meta" SET "enableQqSso" = false WHERE "enableQqSso" IS NOT NULL`);
        // Idempotent: the column may already exist from a manual apply.
        await queryRunner.query(`ALTER TABLE "user_profile" ADD COLUMN IF NOT EXISTS "qqSsoOpenId" varchar(128)`);
        await queryRunner.query(`COMMENT ON COLUMN "user_profile"."qqSsoOpenId" IS 'QQ OpenSDK mobile-app OpenID for native SSO binding.'`);
        await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_user_profile_qqSsoOpenId" ON "user_profile" ("qqSsoOpenId") WHERE "qqSsoOpenId" IS NOT NULL`);
    }

    async down(queryRunner) {
        await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_user_profile_qqSsoOpenId"`);
        await queryRunner.query(`ALTER TABLE "user_profile" DROP COLUMN IF EXISTS "qqSsoOpenId"`);
        await queryRunner.query(`ALTER TABLE "meta" ALTER COLUMN "enableQqSso" SET DEFAULT true`);
    }
}
