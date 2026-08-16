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
				<div class="_gaps_m">
					<MkInput v-model="registerUsername" type="text" pattern="^[a-zA-Z0-9_]{1,20}$" :spellcheck="false" autocomplete="username" required>
						<template #prefix>@</template>
						<template #label>{{ i18n.ts.username }}</template>
					</MkInput>
					<MkSwitch v-model="useQQProfile">
						{{ i18n.ts._qqSignin.useQQProfile }}
					</MkSwitch>
					<MkButton primary gradate rounded large @click="submitRegister">
						<i class="ti ti-user-plus"></i> {{ i18n.ts._qqSignin.registerSubmit }}
					</MkButton>
				</div>
			</FormSection>

			<FormSection>
				<template #label>{{ i18n.ts._qqSignin.bindExisting }}</template>
				<div class="_gaps_m">
					<MkInput v-model="bindUsername" type="text" :spellcheck="false" autocomplete="username" required>
						<template #prefix>@</template>
						<template #label>{{ i18n.ts.username }}</template>
					</MkInput>
					<MkInput v-model="bindPassword" type="password" autocomplete="current-password" required>
						<template #prefix><i class="ti ti-lock"></i></template>
						<template #label>{{ i18n.ts.password }}</template>
					</MkInput>
					<MkButton primary rounded large @click="submitBind">
						<i class="ti ti-link"></i> {{ i18n.ts._qqSignin.bindSubmit }}
					</MkButton>
				</div>
			</FormSection>
		</div>
	</div>

	<!-- Native POST forms: the backend answers with a 302 that must be a
	top-level navigation (App Links deep links only fire that way). -->
	<form ref="registerForm" method="post" action="/api/qq/callback" hidden>
		<input type="hidden" name="ticket" :value="ticket">
		<input type="hidden" name="action" value="register">
		<input type="hidden" name="username" value="">
		<input type="hidden" name="useQQProfile" value="">
	</form>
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
import MkInput from '@/components/MkInput.vue';
import MkButton from '@/components/MkButton.vue';
import MkSwitch from '@/components/MkSwitch.vue';
import MkInfo from '@/components/MkInfo.vue';
import FormSection from '@/components/form/section.vue';
import { i18n } from '@/i18n.js';
import { definePage } from '@/page.js';
import { mainRouter } from '@/router.js';

const props = withDefaults(defineProps<{
	ticket?: string;
	nickname?: string;
	avatar?: string;
	error?: string;
	username?: string;
}>(), {
	ticket: undefined,
	nickname: undefined,
	avatar: undefined,
	error: undefined,
	username: undefined,
});

const registerForm = useTemplateRef('registerForm');
const bindForm = useTemplateRef('bindForm');

const registerUsername = ref('');
const useQQProfile = ref(true);
const bindUsername = ref('');
const bindPassword = ref('');

const hasTicket = computed(() => !!props.ticket);
const errorMessage = computed(() => props.error ?? '');

onMounted(() => {
	registerUsername.value = props.username ?? '';
});

function backToHome() {
	mainRouter.push('/');
}

function submitRegister() {
	const form = registerForm.value;
	if (form == null) return;
	const inputs = form.elements;
	(inputs.namedItem('username') as HTMLInputElement).value = registerUsername.value;
	(inputs.namedItem('useQQProfile') as HTMLInputElement).value = useQQProfile.value ? 'on' : '';
	form.submit();
}

function submitBind() {
	const form = bindForm.value;
	if (form == null) return;
	const inputs = form.elements;
	(inputs.namedItem('username') as HTMLInputElement).value = bindUsername.value;
	(inputs.namedItem('password') as HTMLInputElement).value = bindPassword.value;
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
