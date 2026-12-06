/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// Existing production columns are adopted without changing their values.
export class ReconcileCaptRawTokenMetadata1792751268976 {
	name = 'ReconcileCaptRawTokenMetadata1792751268976';

	async up(queryRunner) {
		await queryRunner.query(`ALTER TABLE "access_token" ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMP WITH TIME ZONE`);
		await queryRunner.query(`ALTER TABLE "access_token" ADD COLUMN IF NOT EXISTS "deviceId" character varying(128)`);
		await queryRunner.query(`ALTER TABLE "access_token" ADD COLUMN IF NOT EXISTS "tokenKind" character varying(32)`);
		await queryRunner.query(`ALTER TABLE "access_token" ALTER COLUMN "deviceId" DROP DEFAULT`);
		await queryRunner.query(`ALTER TABLE "access_token" ALTER COLUMN "tokenKind" DROP DEFAULT`);
		await queryRunner.query(`COMMENT ON COLUMN "user_profile"."phone" IS 'The phone number of the User.'`);
		await queryRunner.query(`COMMENT ON COLUMN "user_profile"."qqOpenId" IS 'QQ互联 OpenID for social login binding.'`);
	}

	async down(queryRunner) {
		// Production already had these columns before this migration. Keep their data on rollback.
		await queryRunner.query(`COMMENT ON COLUMN "user_profile"."qqOpenId" IS NULL`);
		await queryRunner.query(`COMMENT ON COLUMN "user_profile"."phone" IS NULL`);
		await queryRunner.query(`ALTER TABLE "access_token" ALTER COLUMN "deviceId" SET DEFAULT NULL`);
		await queryRunner.query(`ALTER TABLE "access_token" ALTER COLUMN "tokenKind" SET DEFAULT NULL`);
	}
}
