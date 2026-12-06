/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class SharedQqRegistration1792839673768 {
	name = 'SharedQqRegistration1792839673768';

	async up(queryRunner) {
		await queryRunner.query('CREATE TABLE "qq_auth_ticket" ("hash" character varying(64) NOT NULL, "identity" jsonb NOT NULL, "client" character varying(8) NOT NULL, "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL, CONSTRAINT "PK_qq_auth_ticket_hash" PRIMARY KEY ("hash"))');
		await queryRunner.query('CREATE INDEX "IDX_qq_auth_ticket_expiresAt" ON "qq_auth_ticket" ("expiresAt")');
		await queryRunner.query('ALTER TABLE "user_pending" ADD "qqIdentity" jsonb');
		await queryRunner.query('ALTER TABLE "user_pending" ADD "qqUseProfile" boolean NOT NULL DEFAULT false');
		await queryRunner.query('ALTER TABLE "user_pending" ADD "signupClient" character varying(8) NOT NULL DEFAULT \'web\'');
	}

	async down(queryRunner) {
		await queryRunner.query('ALTER TABLE "user_pending" DROP COLUMN "signupClient"');
		await queryRunner.query('ALTER TABLE "user_pending" DROP COLUMN "qqUseProfile"');
		await queryRunner.query('ALTER TABLE "user_pending" DROP COLUMN "qqIdentity"');
		await queryRunner.query('DROP TABLE "qq_auth_ticket"');
	}
}

