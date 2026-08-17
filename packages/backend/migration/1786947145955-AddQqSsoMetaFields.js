/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class AddQqSsoMetaFields1786947145955 {
    async up(queryRunner) {
        await queryRunner.query(`ALTER TABLE "meta" ADD COLUMN "enableQqSso" boolean NOT NULL DEFAULT true`);
        await queryRunner.query(`ALTER TABLE "meta" ADD COLUMN "qqSsoAppId" varchar(256)`);
        await queryRunner.query(`ALTER TABLE "meta" ADD COLUMN "qqSsoAppKey" varchar(256)`);
        await queryRunner.query(`ALTER TABLE "meta" ADD COLUMN "qqAllowSignup" boolean NOT NULL DEFAULT true`);
        await queryRunner.query(`ALTER TABLE "meta" ADD COLUMN "qqAllowBind" boolean NOT NULL DEFAULT true`);
    }
    async down(queryRunner) {
        await queryRunner.query(`ALTER TABLE "meta" DROP COLUMN "qqAllowBind"`);
        await queryRunner.query(`ALTER TABLE "meta" DROP COLUMN "qqAllowSignup"`);
        await queryRunner.query(`ALTER TABLE "meta" DROP COLUMN "qqSsoAppKey"`);
        await queryRunner.query(`ALTER TABLE "meta" DROP COLUMN "qqSsoAppId"`);
        await queryRunner.query(`ALTER TABLE "meta" DROP COLUMN "enableQqSso"`);
    }
}
