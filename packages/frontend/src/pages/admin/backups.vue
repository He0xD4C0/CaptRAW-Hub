<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<PageWithHeader>
	<div class="_spacer" style="--MI_SPACER-w: 1000px; --MI_SPACER-min: 16px; --MI_SPACER-max: 32px;">
		<div class="_gaps_m">
			<MkInfo>{{ i18n.ts._backups.description }}</MkInfo>
			<MkInfo v-if="loadError" warn role="alert">{{ loadError }}</MkInfo>
			<div :class="$style.actions">
				<MkButton primary :disabled="!status?.local.ready || busy" :wait="actionPending" @click="runBackup"><i class="ti ti-database-export"></i> {{ i18n.ts._backups.run }}</MkButton>
				<MkButton :wait="refreshing" @click="refresh"><i class="ti ti-refresh"></i> {{ i18n.ts.reload }}</MkButton>
			</div>
			<MkLoading v-if="!status && refreshing"/>
			<template v-if="status">
				<div :class="$style.grid">
					<div class="_panel _gaps_s" :class="$style.card">
						<strong>{{ i18n.ts._backups.overview }}</strong>
						<MkKeyValue><template #key>{{ i18n.ts._backups.environment }}</template><template #value>{{ environmentLabel(status.environment) }}</template></MkKeyValue>
						<MkKeyValue><template #key>{{ i18n.ts._backups.lastSuccess }}</template><template #value><MkTime v-if="status.lastSuccessAt" :key="status.lastSuccessAt" :time="new Date(status.lastSuccessAt)" mode="detail"/><span v-else>{{ i18n.ts._backups.never }}</span></template></MkKeyValue>
						<MkKeyValue><template #key>{{ i18n.ts._backups.nextAt }}</template><template #value><MkTime v-if="status.nextAt" :key="status.nextAt" :time="new Date(status.nextAt)" mode="detail"/><span v-else>{{ i18n.ts._backups.notScheduled }}</span></template></MkKeyValue>
						<MkKeyValue><template #key>{{ i18n.ts._backups.lastCleanup }}</template><template #value><MkTime v-if="status.cleanup?.lastRunAt" :key="status.cleanup.lastRunAt" :time="new Date(status.cleanup.lastRunAt)" mode="detail"/><span v-else>{{ i18n.ts._backups.never }}</span></template></MkKeyValue>
						<MkKeyValue><template #key>{{ i18n.ts._backups.nextCleanup }}</template><template #value><MkTime v-if="status.cleanup?.nextAt" :key="status.cleanup.nextAt" :time="new Date(status.cleanup.nextAt)" mode="detail"/><span v-else>{{ i18n.ts._backups.notScheduled }}</span></template></MkKeyValue>
						<small>{{ i18n.ts._backups.lastSuccessHint }}</small>
					</div>
					<div class="_panel _gaps_s" :class="$style.card">
						<strong>{{ i18n.ts._backups.readiness }}</strong>
						<MkKeyValue oneline><template #key>{{ i18n.ts._backups.local }}</template><template #value>{{ readiness(status.local.ready) }}</template></MkKeyValue>
						<MkKeyValue oneline><template #key>{{ i18n.ts._backups.remote }}</template><template #value>{{ !status.remote.configured ? i18n.ts._backups.notConfigured : readiness(status.remote.ready) }}</template></MkKeyValue>
						<MkKeyValue oneline><template #key>{{ i18n.ts._backups.media }}</template><template #value>{{ !status.media.configured ? i18n.ts._backups.notConfigured : readiness(status.media.ready) }}</template></MkKeyValue>
						<MkKeyValue oneline><template #key>{{ i18n.ts._backups.runner }}</template><template #value>{{ status.runner.configured ? i18n.ts._backups.configured : i18n.ts._backups.notConfigured }}</template></MkKeyValue>
						<MkKeyValue oneline><template #key>{{ i18n.ts._backups.release }}</template><template #value>{{ completeness(status.release.complete) }}</template></MkKeyValue>
						<small v-if="status.release.version">{{ status.release.version }}</small>
						<code v-if="status.release.imageId" :class="$style.hash">{{ status.release.imageId }}</code>
					</div>
				</div>
				<MkInfo v-if="!status.remote.configured || !status.remote.ready" warn>{{ i18n.ts._backups.remoteNotReady }}</MkInfo>
				<MkInfo v-if="!status.media.ready || !status.release.complete" warn>{{ i18n.ts._backups.incompleteWarning }}</MkInfo>
				<div v-if="status.activeJob" class="_panel _gaps_s" :class="$style.card" aria-live="polite">
					<strong>{{ i18n.ts._backups.activeJob }}: {{ kindLabel(status.activeJob.kind) }}</strong>
					<span>{{ stageLabel(status.activeJob.stage) }} · {{ repositoryLabel(status.activeJob.repository) }}</span>
					<template v-if="status.activeJob.progress">
						<progress v-if="status.activeJob.progress.percent != null" :value="status.activeJob.progress.percent" max="1" :class="$style.progress" :aria-label="i18n.ts._backups.progress"></progress>
						<span>{{ bytes(status.activeJob.progress.bytesDone) }} / {{ bytes(status.activeJob.progress.totalBytes) }}</span>
					</template>
				</div>

				<MkFolder>
					<template #label><i class="ti ti-clock"></i> {{ i18n.ts._backups.schedule }}</template>
					<div class="_gaps_m">
						<MkSwitch v-model="settings.enabled" :disabled="busy">{{ i18n.ts._backups.scheduleEnabled }}</MkSwitch>
						<MkInput v-model="settings.intervalMinutes" type="number" :min="15" :max="1440" :step="1" :disabled="busy"><template #label>{{ i18n.ts._backups.intervalMinutes }}</template></MkInput>
						<MkSwitch v-model="settings.cleanupEnabled" :disabled="busy">{{ i18n.ts._backups.cleanupEnabled }}</MkSwitch>
						<MkRadios v-model="settings.localRetention" :options="localRetentionOptions"><template #label>{{ i18n.ts._backups.localRetention }}</template></MkRadios>
						<div v-if="settings.localRetention === 'tiered'" :class="$style.grid">
							<MkInput v-model="settings.localFullDays" type="number" :min="1" :max="30" :step="1" :disabled="busy"><template #label>{{ i18n.ts._backups.localFullDays }}</template></MkInput>
							<MkInput v-model="settings.localDailyDays" type="number" :min="7" :max="3650" :step="1" :disabled="busy"><template #label>{{ i18n.ts._backups.localDailyDays }}</template></MkInput>
							<MkInput v-model="settings.localMonthlyMonths" type="number" :min="1" :max="120" :step="1" :disabled="busy"><template #label>{{ i18n.ts._backups.localMonthlyMonths }}</template></MkInput>
						</div>
						<MkInput v-model="settings.failedCheckpointDays" type="number" :min="1" :max="365" :step="1" :disabled="busy || !settings.cleanupEnabled"><template #label>{{ i18n.ts._backups.failedCheckpointDays }}</template><template #caption>{{ i18n.ts._backups.failedCheckpointHint }}</template></MkInput>
						<MkInfo warn>{{ i18n.ts._backups.localRetentionWarning }}</MkInfo>
						<MkRadios v-model="settings.remoteRetention" :options="retentionOptions"><template #label>{{ i18n.ts._backups.remoteRetention }}</template></MkRadios>
						<MkInput v-if="settings.remoteRetention === 'days'" v-model="settings.remoteDays" type="number" :min="7" :max="3650" :step="1" :disabled="busy"><template #label>{{ i18n.ts._backups.remoteDays }}</template><template #caption>{{ i18n.ts._backups.retentionWarning }}</template></MkInput>
						<div :class="$style.actions">
							<MkButton :disabled="busy || previewPending || status.activeJob != null" :wait="previewPending" @click="loadRetentionPreview(true)"><i class="ti ti-list-search"></i> {{ i18n.ts._backups.refreshCleanupPreview }}</MkButton>
							<MkButton primary :disabled="busy || !validSettings" @click="saveSettings">{{ i18n.ts.save }}</MkButton>
							<MkButton :disabled="busy || !cleanupCanRun" @click="runCleanup"><i class="ti ti-trash"></i> {{ i18n.ts._backups.runCleanup }}</MkButton>
						</div>
						<div v-if="retentionPreview" class="_panel _gaps_s" :class="$style.card">
							<strong>{{ i18n.ts._backups.cleanupPreview }}</strong>
							<MkInfo v-if="!retentionPreview.eligible" warn>{{ reasonLabel(retentionPreview.freshness.reason) }}</MkInfo>
							<MkInfo v-else-if="retentionPreview.snapshots.removeCount === 0 && retentionPreview.failedCheckpoints.removeCount === 0">{{ i18n.ts._backups.cleanupNothing }}</MkInfo>
							<MkKeyValue oneline><template #key>{{ i18n.ts._backups.keepSnapshots }}</template><template #value>{{ number(retentionPreview.snapshots.keepCount) }}</template></MkKeyValue>
							<MkKeyValue oneline><template #key>{{ i18n.ts._backups.deleteSnapshots }}</template><template #value>{{ number(retentionPreview.snapshots.removeCount) }}</template></MkKeyValue>
							<MkKeyValue oneline><template #key>{{ i18n.ts._backups.deleteCheckpoints }}</template><template #value>{{ number(retentionPreview.failedCheckpoints.removeCount) }} · {{ bytes(retentionPreview.failedCheckpoints.removeBytes) }}</template></MkKeyValue>
							<small><MkTime :key="retentionPreview.generatedAt" :time="new Date(retentionPreview.generatedAt)" mode="detail"/></small>
						</div>
					</div>
				</MkFolder>

				<MkFolder>
					<template #label><i class="ti ti-cloud-lock"></i> {{ i18n.ts._backups.remoteSetup }}</template>
					<div class="_gaps_m">
						<MkInfo warn>{{ i18n.ts._backups.remoteSetupHint }}</MkInfo>
						<p v-if="status.remote.configured" :class="$style.hash">{{ status.remote.endpoint }} / {{ status.remote.bucket }} / {{ status.remote.prefix }}</p>
						<MkInput v-model="remote.endpoint" type="url" :disabled="busy" autocomplete="off"><template #label>{{ i18n.ts._backups.endpoint }}</template><template #caption>{{ i18n.ts._backups.endpointHint }}</template></MkInput>
						<div :class="$style.grid">
							<MkInput v-model="remote.bucket" :disabled="busy" autocomplete="off"><template #label>{{ i18n.ts._backups.bucket }}</template></MkInput>
							<MkInput v-model="remote.region" :disabled="busy" autocomplete="off"><template #label>{{ i18n.ts._backups.region }}</template></MkInput>
						</div>
						<MkInput v-model="remote.prefix" :disabled="busy" autocomplete="off"><template #label>{{ i18n.ts._backups.prefix }}</template></MkInput>
						<MkInput v-model="remote.accessKey" type="password" :disabled="busy" autocomplete="new-password"><template #label>{{ i18n.ts._backups.accessKey }}</template></MkInput>
						<MkInput v-model="remote.secretKey" type="password" :disabled="busy" autocomplete="new-password"><template #label>{{ i18n.ts._backups.secretKey }}</template></MkInput>
						<MkInput v-model="remote.encryptionPassword" type="password" :disabled="busy" autocomplete="new-password"><template #label>{{ i18n.ts._backups.repositoryPassword }}</template><template #caption>{{ i18n.ts._backups.passwordHint }}</template></MkInput>
						<MkSwitch v-model="remote.initialize" :disabled="busy">{{ i18n.ts._backups.initialize }}<template #caption>{{ i18n.ts._backups.initializeHint }}</template></MkSwitch>
						<MkButton primary :disabled="busy || !validRemote" @click="saveRemote">{{ i18n.ts.save }}</MkButton>
					</div>
				</MkFolder>

				<MkFolder>
					<template #label><i class="ti ti-photo-shield"></i> {{ i18n.ts._backups.mediaSetup }}</template>
					<div class="_gaps_m">
						<MkInfo warn>{{ i18n.ts._backups.mediaSetupHint }}</MkInfo>
						<p v-if="status.media.configured" :class="$style.hash">{{ status.media.endpoint }} / {{ status.media.bucket }} / {{ status.media.prefix }}</p>
						<MkInput v-model="media.endpoint" type="url" :disabled="busy" autocomplete="off"><template #label>{{ i18n.ts._backups.endpoint }}</template><template #caption>{{ i18n.ts._backups.endpointHint }}</template></MkInput>
						<MkInput v-model="media.bucket" :disabled="busy" autocomplete="off"><template #label>{{ i18n.ts._backups.bucket }}</template></MkInput>
						<MkInput v-model="media.prefix" :disabled="busy" autocomplete="off"><template #label>{{ i18n.ts._backups.prefix }}</template></MkInput>
						<MkInput v-model="media.accessKey" type="password" :disabled="busy" autocomplete="new-password"><template #label>{{ i18n.ts._backups.accessKey }}</template></MkInput>
						<MkInput v-model="media.secretKey" type="password" :disabled="busy" autocomplete="new-password"><template #label>{{ i18n.ts._backups.secretKey }}</template></MkInput>
						<MkSwitch v-model="media.confirmed" :disabled="busy">{{ i18n.ts._backups.readOnlyConfirmation }}</MkSwitch>
						<MkButton primary :disabled="busy || !validMedia" @click="saveMedia">{{ i18n.ts.save }}</MkButton>
					</div>
				</MkFolder>
			</template>

			<FormSection>
				<template #label>{{ i18n.ts._backups.snapshots }}</template>
				<div class="_gaps_m">
					<MkRadios v-model="repository" :options="repositoryOptions"><template #label>{{ i18n.ts._backups.repository }}</template></MkRadios>
					<MkButton :disabled="busy || !repositoryAvailable" @click="check()"><i class="ti ti-shield-check"></i> {{ i18n.ts._backups.checkRepository }}</MkButton>
					<MkInfo v-if="repository === 'remote' && !status?.remote.configured" warn>{{ i18n.ts._backups.remoteNotReady }}</MkInfo>
					<p v-if="!visibleSnapshots.length">{{ i18n.ts._backups.noSnapshots }}</p>
					<article v-for="snapshot in visibleSnapshots" :key="snapshot.id" class="_panel _gaps_s" :class="$style.card">
						<strong><MkTime :time="new Date(snapshot.createdAt)" mode="detail"/> · {{ environmentLabel(snapshot.environment) }}</strong>
						<code :class="$style.hash">{{ snapshot.id }}</code>
						<div :class="$style.badges">
							<span>{{ i18n.ts._backups.release }}: {{ completeness(snapshot.releaseComplete) }}</span>
							<span>{{ i18n.ts._backups.media }}: {{ completeness(snapshot.mediaComplete) }}</span>
							<span>{{ i18n.ts._backups.remote }}: {{ snapshot.offsite ? i18n.ts._backups.copied : i18n.ts._backups.notCopied }}</span>
						</div>
						<small>{{ countSummary(snapshot.counts) }}</small>
						<MkKeyValue oneline><template #key>{{ i18n.ts._backups.checkedAt }}</template><template #value><MkTime v-if="checkedAt(snapshot)" :key="checkedAt(snapshot) ?? undefined" :time="new Date(checkedAt(snapshot)!)" mode="detail"/><span v-else>{{ i18n.ts._backups.never }}</span></template></MkKeyValue>
						<MkKeyValue oneline><template #key>{{ i18n.ts._backups.rehearsedAt }}</template><template #value><MkTime v-if="rehearsedAt(snapshot)" :key="rehearsedAt(snapshot) ?? undefined" :time="new Date(rehearsedAt(snapshot)!)" mode="detail"/><span v-else>{{ i18n.ts._backups.never }}</span></template></MkKeyValue>
						<div :class="$style.actions">
							<MkButton small :disabled="busy || !repositoryAvailable" @click="check(snapshot.id)">{{ i18n.ts._backups.checkSnapshot }}</MkButton>
							<MkButton small :disabled="busy || !repositoryAvailable" @click="exportSnapshot(snapshot.id)"><i class="ti ti-file-lock"></i> {{ i18n.ts._backups.export }}</MkButton>
							<MkButton small :disabled="busy || !repositoryAvailable || !status?.runner.configured" @click="rehearse(snapshot.id)">{{ i18n.ts._backups.rehearse }}</MkButton>
						</div>
					</article>
				</div>
			</FormSection>

			<FormSection>
				<template #label>{{ i18n.ts._backups.history }}</template>
				<div class="_gaps_m">
					<p v-if="!jobs.length">{{ i18n.ts._backups.noJobs }}</p>
					<article v-for="job in jobs" :key="job.id" class="_panel _gaps_s" :class="$style.card">
						<strong>{{ kindLabel(job.kind) }} · {{ stateLabel(job.state) }} · {{ repositoryLabel(job.repository) }}</strong>
						<span><MkTime :time="new Date(job.createdAt)" mode="detail"/> · {{ stageLabel(job.stage) }}</span>
						<progress v-if="job.progress?.percent != null" :value="job.progress.percent" max="1" :class="$style.progress" :aria-label="i18n.ts._backups.progress"></progress>
						<MkInfo v-if="job.error || job.remoteError" warn>{{ reasonLabel(job.error ?? job.remoteError) }}</MkInfo>
						<template v-if="job.rehearsal">
							<small>{{ countSummary(job.rehearsal.counts) }}</small>
							<span>{{ i18n.ts._backups.oidcKey }}: {{ verification(job.rehearsal.oidcKeyPreserved) }} · {{ i18n.ts._backups.media }}: {{ verification(job.rehearsal.mediaVerified) }} · {{ i18n.ts._backups.appHealth }}: {{ verification(job.rehearsal.appHealthy) }}</span>
							<span>{{ i18n.ts._backups.rehearsalExpires }}: <MkTime :time="new Date(job.rehearsal.expiresAt)" mode="detail"/></span>
							<span v-if="job.rehearsal.expiresAt <= now">{{ i18n.ts._backups.rehearsalExpired }}</span>
							<MkButton small :disabled="!canOpenRehearsal(job)" @click="openRehearsal(job)"><i class="ti ti-external-link"></i> {{ i18n.ts._backups.openRehearsal }}</MkButton>
						</template>
						<template v-if="job.kind === 'export' && job.state === 'succeeded'">
							<span>{{ job.exportEncrypted ? i18n.ts._backups.encrypted : i18n.ts._backups.incomplete }} · {{ bytes(job.exportBytes ?? 0) }}</span>
							<code v-if="job.exportSha256" :class="$style.hash">SHA-256: {{ job.exportSha256 }}</code>
							<span v-if="job.exportExpiresAt">{{ i18n.ts._backups.exportExpires }}: <MkTime :time="new Date(job.exportExpiresAt)" mode="detail"/></span>
							<MkButton v-if="job.exportAvailable" small :disabled="actionPending" @click="download(job)"><i class="ti ti-download"></i> {{ i18n.ts.download }}</MkButton>
							<span v-else>{{ i18n.ts._backups.exportExpired }}</span>
						</template>
						<template v-if="job.kind === 'cleanup' && job.cleanup">
							<MkInfo v-if="job.cleanup.skipped" warn>{{ reasonLabel(job.cleanup.reason) }}</MkInfo>
							<span>{{ i18n.ts._backups.cleanupRemovedSnapshots }}: {{ number(job.cleanup.snapshotsRemoved) }} / {{ number(job.cleanup.snapshotCandidates) }}</span>
							<span>{{ i18n.ts._backups.cleanupRemovedCheckpoints }}: {{ number(job.cleanup.checkpointsRemoved) }} / {{ number(job.cleanup.checkpointCandidates) }} · {{ bytes(job.cleanup.checkpointBytesRemoved) }}</span>
						</template>
					</article>
				</div>
			</FormSection>

			<MkFolder v-if="status?.legacy">
				<template #label>{{ i18n.ts._backups.legacy }} ({{ number(status.legacy.count) }})</template>
				<div class="_gaps_m">
					<MkInfo>{{ i18n.ts._backups.legacyHint }}</MkInfo>
					<div v-for="file in status.legacy.files" :key="file.name" :class="$style.legacy">
						<code :class="$style.hash">{{ file.name }}</code>
						<small>{{ bytes(file.bytes) }} · <MkTime :time="new Date(file.modifiedAt)" mode="detail"/></small>
					</div>
				</div>
			</MkFolder>
		</div>
	</div>
</PageWithHeader>
</template>

<script lang="ts" setup>
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, reactive, ref } from 'vue';
import MkButton from '@/components/MkButton.vue';
import MkFolder from '@/components/MkFolder.vue';
import MkInfo from '@/components/MkInfo.vue';
import MkInput from '@/components/MkInput.vue';
import MkKeyValue from '@/components/MkKeyValue.vue';
import MkRadios from '@/components/MkRadios.vue';
import MkSwitch from '@/components/MkSwitch.vue';
import FormSection from '@/components/form/section.vue';
import { misskeyApi } from '@/utility/misskey-api.js';
import { i18n } from '@/i18n.js';
import { definePage } from '@/page.js';
import bytes from '@/filters/bytes.js';
import number from '@/filters/number.js';
import * as os from '@/os.js';

type Repository = 'local' | 'remote';
type Counts = { users: number; notes: number; files: number; migrations: number };
type Settings = {
	enabled: boolean; intervalMinutes: number; cleanupEnabled: boolean; localRetention: 'tiered' | 'keep-all';
	localFullDays: number; localDailyDays: number; localMonthlyMonths: number; failedCheckpointDays: number;
	remoteRetention: 'keep-all' | 'days'; remoteDays: number;
};
type Snapshot = {
	id: string; createdAt: number; environment: string; releaseComplete: boolean; mediaComplete: boolean; offsite: boolean; counts: Counts;
	checkedAt: number | null; remoteCheckedAt?: number | null; rehearsedAt: number | null; remoteRehearsedAt?: number | null;
	localMissingAt?: number;
};
type Job = {
	id: string; kind: string; repository: Repository; state: string; stage: string; createdAt: number; finishedAt?: number;
	error?: string; remoteError?: string; progress: { percent: number | null; bytesDone: number; totalBytes: number } | null;
	exportAvailable: boolean; exportExpiresAt?: number; exportBytes?: number; exportSha256?: string; exportEncrypted?: boolean;
	rehearsal?: { counts: Counts; oidcKeyPreserved: boolean; mediaVerified: boolean; appHealthy: boolean; expiresAt: number };
	cleanup?: { skipped: boolean; reason: string | null; snapshotCandidates: number; snapshotsRemoved: number; checkpointCandidates: number; checkpointsRemoved: number; checkpointBytesRemoved: number };
};
type BackupStatus = {
	environment: string; testStorageEndpoint?: string | null; local: { ready: boolean; retention: 'tiered' | 'keep-all' }; remote: { configured: boolean; ready: boolean; endpoint?: string; bucket?: string; prefix?: string };
	media: { configured: boolean; ready: boolean; endpoint?: string; bucket?: string; prefix?: string }; runner: { configured: boolean; publicUrl?: string | null };
	release: { complete: boolean; version?: string; imageId?: string }; settings: Settings; activeJob: Job | null; lastSuccessAt: number | null; nextAt: number | null;
	cleanup: { enabled: boolean; nextAt: number | null; lastRunAt: number | null; lastResult: Record<string, unknown> | null };
	legacy: { count: number; files: { name: string; bytes: number; modifiedAt: number }[] };
};
type RetentionPreview = {
	generatedAt: number; eligible: boolean; policy: Settings;
	freshness: { eligible: boolean; reason: string | null; latestManagedAt: number | null; age: number | null };
	snapshots: { total: number; keepCount: number; removeCount: number; remove: { id: string; time: string; tags: string[] }[] };
	failedCheckpoints: { total: number; removeCount: number; removeBytes: number; entries: { id: string; bytes: number; newestAt: number; eligible: boolean; reason: string | null }[] };
};

const status = ref<BackupStatus | null>(null);
const jobs = ref<Job[]>([]);
const snapshots = ref<Snapshot[]>([]);
const refreshing = ref(false);
const actionPending = ref(false);
const previewPending = ref(false);
const loadError = ref('');
const repository = ref<Repository>('local');
const now = ref(Date.now());
const settings = reactive<Settings>({ enabled: false, intervalMinutes: 15, cleanupEnabled: true, localRetention: 'tiered', localFullDays: 7, localDailyDays: 30, localMonthlyMonths: 12, failedCheckpointDays: 14, remoteRetention: 'keep-all', remoteDays: 30 });
const retentionPreview = ref<RetentionPreview | null>(null);
const emptyRemote = () => ({ endpoint: '', bucket: '', region: 'auto', prefix: '', accessKey: '', secretKey: '', encryptionPassword: '', initialize: false });
const emptyMedia = () => ({ endpoint: '', bucket: '', prefix: '', accessKey: '', secretKey: '', confirmed: false });
const remote = reactive(emptyRemote());
const media = reactive(emptyMedia());
let settingsLoaded = false;
let poll: number | undefined;
let active = false;

const busy = computed(() => actionPending.value || loadError.value !== '' || status.value == null || status.value.activeJob != null);
const repositoryAvailable = computed(() => status.value?.local.ready && (repository.value === 'local' || status.value.remote.configured));
const visibleSnapshots = computed(() => snapshots.value.filter(snapshot => repository.value === 'local' ? !snapshot.localMissingAt : snapshot.offsite));
const repositoryOptions = computed(() => [{ value: 'local' as const, label: i18n.ts._backups.local }, { value: 'remote' as const, label: i18n.ts._backups.remote }]);
const retentionOptions = computed(() => [{ value: 'keep-all' as const, label: i18n.ts._backups.keepAll, disabled: busy.value }, { value: 'days' as const, label: i18n.ts._backups.byDays, disabled: busy.value }]);
const localRetentionOptions = computed(() => [{ value: 'tiered' as const, label: i18n.ts._backups.tiered, disabled: busy.value }, { value: 'keep-all' as const, label: i18n.ts._backups.keepAll, disabled: busy.value }]);
const rehearsalUrl = computed(() => {
	try {
		const url = new URL(status.value?.runner.publicUrl ?? '');
		if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname) || !['3001', '3002'].includes(url.port) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
		return url.href;
	} catch {
		return null;
	}
});
const latestRehearsal = computed(() => jobs.value.filter(job => job.kind === 'restore-rehearsal').reduce<Job | null>((latest, job) => !latest || job.createdAt > latest.createdAt ? job : latest, null));
const validSettings = computed(() => Number.isInteger(settings.intervalMinutes) && settings.intervalMinutes >= 15 && settings.intervalMinutes <= 1440 &&
	Number.isInteger(settings.localFullDays) && settings.localFullDays >= 1 && settings.localFullDays <= 30 &&
	Number.isInteger(settings.localDailyDays) && settings.localDailyDays >= 7 && settings.localDailyDays <= 3650 && settings.localDailyDays >= settings.localFullDays &&
	Number.isInteger(settings.localMonthlyMonths) && settings.localMonthlyMonths >= 1 && settings.localMonthlyMonths <= 120 &&
	Number.isInteger(settings.failedCheckpointDays) && settings.failedCheckpointDays >= 1 && settings.failedCheckpointDays <= 365 &&
	Number.isInteger(settings.remoteDays) && settings.remoteDays >= 7 && settings.remoteDays <= 3650);
const previewMatchesSettings = computed(() => retentionPreview.value != null &&
	retentionPreview.value.policy.cleanupEnabled === settings.cleanupEnabled &&
	retentionPreview.value.policy.localRetention === settings.localRetention &&
	retentionPreview.value.policy.localFullDays === settings.localFullDays &&
	retentionPreview.value.policy.localDailyDays === settings.localDailyDays &&
	retentionPreview.value.policy.localMonthlyMonths === settings.localMonthlyMonths &&
	retentionPreview.value.policy.failedCheckpointDays === settings.failedCheckpointDays);
const cleanupCanRun = computed(() => {
	const preview = retentionPreview.value;
	return status.value?.cleanup.enabled === true && preview?.eligible === true && previewMatchesSettings.value &&
		(preview.snapshots.removeCount > 0 || preview.failedCheckpoints.removeCount > 0);
});
const validRemote = computed(() => validStorage(remote) && /^[A-Za-z0-9_-]{1,64}$/.test(remote.region) && remote.encryptionPassword.length >= 16 && remote.encryptionPassword.length <= 1024);
const validMedia = computed(() => validStorage(media) && media.confirmed);

function validStorage(value: { endpoint: string; bucket: string; prefix: string; accessKey: string; secretKey: string }) {
	try {
		const endpoint = new URL(value.endpoint);
		const allowedTestEndpoint = status.value != null && status.value.environment !== 'production' && endpoint.protocol === 'http:' && endpoint.origin === status.value.testStorageEndpoint;
		return (endpoint.protocol === 'https:' || allowedTestEndpoint) && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash && endpoint.pathname === '/' && value.endpoint.length <= 512 &&
			/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(value.bucket) && /^[A-Za-z0-9/_-]{0,128}$/.test(value.prefix) &&
			value.accessKey.length > 0 && value.accessKey.length <= 256 && value.secretKey.length > 0 && value.secretKey.length <= 1024 && !/[\r\n]/.test(value.accessKey + value.secretKey);
	} catch {
		return false;
	}
}

function readiness(ready: boolean) { return ready ? i18n.ts._backups.ready : i18n.ts._backups.notReady; }

function canOpenRehearsal(job: Job) {
	return job.id === latestRehearsal.value?.id && ['succeeded', 'partial'].includes(job.state) && !!rehearsalUrl.value && !!job.rehearsal?.appHealthy && job.rehearsal.expiresAt > now.value;
}

function openRehearsal(job: Job) {
	now.value = Date.now();
	if (!canOpenRehearsal(job) || !rehearsalUrl.value) return;
	window.open(rehearsalUrl.value, '_blank', 'noopener,noreferrer');
}

function completeness(complete: boolean) { return complete ? i18n.ts._backups.complete : i18n.ts._backups.incomplete; }

function verification(passed: boolean) { return passed ? i18n.ts._backups.passed : i18n.ts._backups.failed; }

function repositoryLabel(value: Repository) { return value === 'remote' ? i18n.ts._backups.remote : i18n.ts._backups.local; }

function environmentLabel(value: string) { return label(i18n.ts._backups._environments, value); }

function kindLabel(value: string) { return label(i18n.ts._backups._kinds, value); }

function stateLabel(value: string) { return label(i18n.ts._backups._states, value); }

function stageLabel(value: string) { return label(i18n.ts._backups._stages, value); }

function label(values: Record<string, string>, value: string) { return values[value] ?? value; }

function reasonLabel(reason?: string | null) { return reason ? label(i18n.ts._backups._errors, reason) : i18n.ts._backups.operationFailed; }

function checkedAt(snapshot: Snapshot) { return repository.value === 'remote' ? snapshot.remoteCheckedAt : snapshot.checkedAt; }

function rehearsedAt(snapshot: Snapshot) { return repository.value === 'remote' ? snapshot.remoteRehearsedAt : snapshot.rehearsedAt; }

function countSummary(counts: Counts) {
	return i18n.tsx._backups.counts({ users: number(counts.users), notes: number(counts.notes), files: number(counts.files), migrations: number(counts.migrations) });
}

function errorText(error: unknown) {
	if (typeof error === 'object' && error != null) {
		const apiError = error as { code?: string; info?: { reason?: string } };
		return reasonLabel(apiError.info?.reason ?? apiError.code);
	}
	return i18n.ts._backups.operationFailed;
}

function retentionPayload() {
	return {
		cleanupEnabled: settings.cleanupEnabled,
		localRetention: settings.localRetention,
		localFullDays: settings.localFullDays,
		localDailyDays: settings.localDailyDays,
		localMonthlyMonths: settings.localMonthlyMonths,
		failedCheckpointDays: settings.failedCheckpointDays,
	};
}

async function loadRetentionPreview(notify = false) {
	if (previewPending.value) return;
	previewPending.value = true;
	try {
		retentionPreview.value = await misskeyApi<RetentionPreview>('admin/backups/retention-preview', retentionPayload());
	} catch (error) {
		if (notify) await os.alert({ type: 'error', title: i18n.ts._backups.operationFailed, text: errorText(error) });
	} finally {
		previewPending.value = false;
	}
}

async function refresh() {
	now.value = Date.now();
	if (refreshing.value) return;
	refreshing.value = true;
	try {
		const results = await Promise.allSettled([
			misskeyApi<BackupStatus>('admin/backups/status'),
			misskeyApi<{ jobs: Job[]; snapshots: Snapshot[] }>('admin/backups/history'),
		]);
		const [statusResult, historyResult] = results;
		if (statusResult.status === 'fulfilled') {
			status.value = statusResult.value;
			if (!settingsLoaded) {
				Object.assign(settings, statusResult.value.settings);
				settingsLoaded = true;
				if (statusResult.value.activeJob == null) void loadRetentionPreview();
			}
		}
		if (historyResult.status === 'fulfilled') {
			jobs.value = historyResult.value.jobs;
			snapshots.value = historyResult.value.snapshots;
		}
		const failed = results.find(result => result.status === 'rejected');
		loadError.value = failed?.status === 'rejected' ? errorText(failed.reason) : '';
	} finally {
		refreshing.value = false;
	}
}

function startPolling() {
	if (active) return;
	active = true;
	void refresh();
	poll = window.setInterval(refresh, 5000);
}

function stopPolling() {
	active = false;
	window.clearInterval(poll);
}

async function perform(operation: () => Promise<void>) {
	if (actionPending.value) return;
	actionPending.value = true;
	try {
		await operation();
	} catch (error) {
		await os.alert({ type: 'error', title: i18n.ts._backups.operationFailed, text: errorText(error) });
	} finally {
		actionPending.value = false;
		await refresh();
	}
}

async function runBackup() {
	await perform(async () => { await misskeyApi('admin/backups/run'); });
}

async function check(snapshotId?: string) {
	const selectedRepository = repository.value;
	await perform(async () => { await misskeyApi('admin/backups/check', { snapshotId, repository: selectedRepository }); });
}

async function saveSettings() {
	await perform(async () => {
		const authentication = await os.authenticateDialog();
		if (authentication.canceled) return;
		await misskeyApi('admin/backups/settings', { ...settings, ...authentication.result });
		await os.success();
	});
}

async function runCleanup() {
	if (!cleanupCanRun.value) return;
	await perform(async () => {
		const details = retentionPreview.value;
		if (!details) return;
		const confirmation = await os.confirm({
			type: 'warning',
			title: i18n.ts._backups.runCleanup,
			text: i18n.tsx._backups.cleanupConfirmation({ snapshots: number(details.snapshots.removeCount), checkpoints: number(details.failedCheckpoints.removeCount) }),
		});
		if (confirmation.canceled) return;
		const authentication = await os.authenticateDialog();
		if (authentication.canceled) return;
		await misskeyApi('admin/backups/cleanup', { confirmation: 'DELETE_EXPIRED', ...authentication.result });
		retentionPreview.value = null;
	});
}

async function saveRemote() {
	await perform(async () => {
		if (remote.initialize && (await os.confirm({ type: 'warning', title: i18n.ts._backups.initialize, text: i18n.ts._backups.initializeHint })).canceled) return;
		const authentication = await os.authenticateDialog();
		if (authentication.canceled) return;
		await misskeyApi('admin/backups/remote-settings', { ...remote, ...authentication.result });
		Object.assign(remote, emptyRemote());
		await os.success();
	});
}

async function saveMedia() {
	await perform(async () => {
		const authentication = await os.authenticateDialog();
		if (authentication.canceled) return;
		const { confirmed, ...configuration } = media;
		if (!confirmed) return;
		await misskeyApi('admin/backups/media-settings', { ...configuration, confirmation: 'READ_ONLY_SOURCE', ...authentication.result });
		Object.assign(media, emptyMedia());
		await os.success();
	});
}

async function exportSnapshot(snapshotId: string) {
	const selectedRepository = repository.value;
	await perform(async () => {
		const password = await os.inputText({ type: 'password', title: i18n.ts._backups.exportPassword, text: i18n.ts._backups.exportHint, minLength: 16, maxLength: 1024, autocomplete: 'new-password' });
		if (password.canceled) return;
		const confirmation = await os.inputText({ type: 'password', title: i18n.ts._backups.confirmPassword, minLength: 16, maxLength: 1024, autocomplete: 'new-password' });
		if (confirmation.canceled) return;
		if (password.result !== confirmation.result) {
			await os.alert({ type: 'error', text: i18n.ts._backups.passwordMismatch });
			return;
		}
		const authentication = await os.authenticateDialog();
		if (authentication.canceled) return;
		await misskeyApi('admin/backups/export', { snapshotId, repository: selectedRepository, encryptionPassword: password.result, ...authentication.result });
	});
}

async function rehearse(snapshotId: string) {
	const selectedRepository = repository.value;
	await perform(async () => {
		if ((await os.confirm({ type: 'warning', title: i18n.ts._backups.rehearse, text: i18n.ts._backups.rehearseHint })).canceled) return;
		const authentication = await os.authenticateDialog();
		if (authentication.canceled) return;
		await misskeyApi('admin/backups/restore-rehearsal', { snapshotId, repository: selectedRepository, confirmation: 'REHEARSAL', ...authentication.result });
	});
}

async function download(job: Job) {
	await perform(async () => {
		const authentication = await os.authenticateDialog();
		if (authentication.canceled) return;
		const result = await misskeyApi<{ url: string }>('admin/backups/download-ticket', { jobId: job.id, ...authentication.result });
		const url = new URL(result.url, window.location.origin);
		if (url.origin !== window.location.origin || url.pathname !== '/api/admin/backups/download') throw new Error('Invalid download URL');
		const link = window.document.createElement('a');
		link.href = url.href;
		link.download = '';
		link.click();
	});
}

onMounted(startPolling);
onActivated(startPolling);
onDeactivated(stopPolling);
onUnmounted(stopPolling);

definePage(() => ({ title: i18n.ts._backups.title, icon: 'ti ti-database-export' }));
</script>

<style lang="scss" module>
.grid {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
	gap: 16px;
}

.card {
	padding: 20px;
	min-width: 0;
	overflow-wrap: anywhere;
}

.actions, .badges {
	display: flex;
	flex-wrap: wrap;
	gap: 8px;
}

.badges > span {
	background: var(--MI_THEME-buttonBg);
	padding: 4px 8px;
	border-radius: var(--MI-radius);
	font-size: 90%;
}

.hash {
	display: block;
	overflow-wrap: anywhere;
	user-select: text;
}

.progress {
	width: 100%;
	accent-color: var(--MI_THEME-accent);
}

.legacy {
	padding-bottom: 12px;
	border-bottom: 1px solid var(--MI_THEME-divider);
}
</style>
