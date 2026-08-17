/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class AddQqUnionId1786949000000 {
    async up(queryRunner) {
        await queryRunner.query(`ALTER TABLE "user_profile" ADD COLUMN IF NOT EXISTS "qqUnionId" varchar(128)`);
        await queryRunner.query(`COMMENT ON COLUMN "user_profile"."qqUnionId" IS 'QQ UnionID shared across the developer group apps.'`);
        await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_user_profile_qqUnionId" ON "user_profile" ("qqUnionId") WHERE "qqUnionId" IS NOT NULL`);
    }

    async down(queryRunner) {
        await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_user_profile_qqUnionId"`);
        await queryRunner.query(`ALTER TABLE "user_profile" DROP COLUMN IF EXISTS "qqUnionId"`);
    }
}
