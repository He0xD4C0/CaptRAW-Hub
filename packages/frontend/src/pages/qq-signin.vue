<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<PageWithHeader :actions="headerActions" :tabs="headerTabs">
	<div class="_spacer" style="--MI_SPACER-w: 500px; --MI_SPACER-min: 16px; --MI_SPACER-max: 32px;">
		<div v-if="!hasTicket" class="_gaps_m">
			<MkInfo :warn="true">
				<b>{{ i18n.ts._qqSignin.errorTitle }}</b>
				<div>{{ errorMessage || i18n.ts._qqSignin.invalidSession }}</div>
			</MkInfo>
			<MkButton primary rounded large @click="backToHome">
				<i class="ti ti-home"></i> {{ i18n.ts._qqSignin.backToHome }}
			</MkButton>
		</div>

		<div v-else class="_gaps_m">
			<FormSection>
				<template #label>{{ i18n.ts._qqSignin.qqIdentity }}</template>
				<div :class="$style.qqIdentity">
					<img v-if="avatar" :src="avatar" :class="$style.qqAvatar" alt="">
					<div v-else :class="[$style.qqAvatar, $style.qqAvatarPlaceholder]"><i class="ti ti-brand-qq"></i></div>
					<div>
						<div :class="$style.qqNickname">{{ nickname }}</div>
						<div :class="$style.qqLabel">QQ</div>
					</div>
				</div>
				<p style="margin: 0;">{{ i18n.ts._qqSignin.notBound }}</p>
			</FormSection>

			<MkInfo v-if="errorMessage" :warn="true">{{ errorMessage }}</MkInfo>

			<FormSection>
				<template #label>{{ i18n.ts._qqSignin.registerNew }}</template>
				<MkButton v-if="appReturnUrl" type="a" :href="appReturnUrl" primary>{{ i18n.ts.continue }}</MkButton>
				<MkInfo v-else-if="emailPending">{{ i18n.ts.verificationEmailSent }}</MkInfo>
				<template v-else-if="metaReady">
					<XServerRules v-if="!acceptedRules" @done="acceptedRules = true" @cancel="backToHome"/>
					<div v-else class="_gaps_m">
						<MkSwitch v-model="useQQProfile" :disabled="busy">{{ i18n.ts._qqSignin.useQQProfile }}</MkSwitch>
						<XSignup :acceptedRules="acceptedRules" :qqTicket="ticket" :client="signupClient" :useQQProfile="useQQProfile" :initialUsername="username" @signup="finishSignup" @busyChanged="busy = $event" @signupEmailPending="emailPending = true"/>
					</div>
				</template>
				<template v-else><MkLoading v-if="!metaFailed"/><MkButton v-else @click="loadMeta">{{ i18n.ts.retry }}</MkButton></template>
			</FormSection>

			<FormSection v-if="!emailPending && !appReturnUrl">
				<template #label>{{ i18n.ts._qqSignin.bindExisting }}</template>
				<div class="_gaps_m">
					<MkInput v-model="bindUsername" :disabled="busy" type="text" :spellcheck="false" autocomplete="username" required>
						<template #prefix>@</template>
						<template #label>{{ i18n.ts.username }}</template>
					</MkInput>
					<MkInput v-model="bindPassword" :disabled="busy" type="password" autocomplete="current-password" required>
						<template #prefix><i class="ti ti-lock"></i></template>
						<template #label>{{ i18n.ts.password }}</template>
					</MkInput>
					<MkButton primary rounded large :disabled="busy" @click="submitBind">
						<i class="ti ti-link"></i> {{ i18n.ts._qqSignin.bindSubmit }}
					</MkButton>
				</div>
			</FormSection>
		</div>
	</div>

	<!-- Native POST forms: the backend answers with a 302 that must be a
	top-level navigation (App Links deep links only fire that way). -->
	<form ref="bindForm" method="post" action="/api/qq/callback" hidden>
		<input type="hidden" name="ticket" :value="ticket">
		<input type="hidden" name="action" value="bind">
		<input type="hidden" name="username" value="">
		<input type="hidden" name="password" value="">
	</form>
</PageWithHeader>
</template>

<script lang="ts" setup>
import { computed, onMounted, ref, useTemplateRef } from 'vue';
import type * as Misskey from 'misskey-js';
import MkInput from '@/components/MkInput.vue';
import MkButton from '@/components/MkButton.vue';
import MkSwitch from '@/components/MkSwitch.vue';
import MkInfo from '@/components/MkInfo.vue';
import FormSection from '@/components/form/section.vue';
import { i18n } from '@/i18n.js';
import { definePage } from '@/page.js';
import { mainRouter } from '@/router.js';
import XSignup from '@/components/MkSignupDialog.form.vue';
import XServerRules from '@/components/MkSignupDialog.rules.vue';
import { fetchInstance } from '@/instance.js';
import { login } from '@/accounts.js';

const props = withDefaults(defineProps<{
	ticket?: string;
	nickname?: string;
	avatar?: string;
	error?: string;
	username?: string;
	client?: string;
}>(), {
	ticket: undefined,
	nickname: undefined,
	avatar: undefined,
	error: undefined,
	username: undefined,
	client: undefined,
});

const bindForm = useTemplateRef('bindForm');

const acceptedRules = ref(false);
const emailPending = ref(false);
const busy = ref(false);
const appReturnUrl = ref<string | null>(null);
const metaReady = ref(false);
const metaFailed = ref(false);
const signupClient = computed(() => props.client === 'android' ? 'android' : 'web');
const useQQProfile = ref(true);
const bindUsername = ref('');
const bindPassword = ref('');

const hasTicket = computed(() => !!props.ticket);
const errorMessage = computed(() => props.error ?? '');

async function loadMeta() {
	metaFailed.value = false;
	try { await fetchInstance(true); metaReady.value = true; } catch { metaFailed.value = true; }
}

onMounted(loadMeta);

function backToHome() {
	mainRouter.push('/');
}

async function finishSignup(result: Misskey.entities.SignupResponse) {
	if (signupClient.value === 'android') {
		appReturnUrl.value = `captraw://qq-callback?token=${encodeURIComponent(result.token)}&id=${encodeURIComponent(result.id)}`;
		window.location.assign(appReturnUrl.value);
		return;
	}
	if (window.opener) {
		window.opener.postMessage({ type: 'qq-login', id: result.id, token: result.token }, window.location.origin);
		window.close();
		return;
	}
	await login(result.token, '/');
}

function submitBind() {
	if (busy.value) return;
	const form = bindForm.value;
	if (form == null) return;
	const inputs = form.elements;
	(inputs.namedItem('username') as HTMLInputElement).value = bindUsername.value;
	(inputs.namedItem('password') as HTMLInputElement).value = bindPassword.value;
	busy.value = true;
	form.submit();
}

const headerActions = computed(() => []);

const headerTabs = computed(() => []);

definePage(() => ({
	title: i18n.ts._qqSignin.title,
	icon: 'ti ti-brand-qq',
}));
</script>

<style lang="scss" module>
.qqIdentity {
	display: flex;
	align-items: center;
	gap: 12px;
	padding: 12px;
	border-radius: 8px;
	background: var(--MI_THEME-accentedBg);
}

.qqAvatar {
	width: 48px;
	height: 48px;
	border-radius: 50%;
	object-fit: cover;
}

.qqAvatarPlaceholder {
	display: flex;
	align-items: center;
	justify-content: center;
	background: var(--MI_THEME-divider);
	font-size: 24px;
	color: var(--MI_THEME-fg);
}

.qqNickname {
	font-weight: 600;
}

.qqLabel {
	font-size: 12px;
	opacity: 0.7;
}
</style>
