<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div class="_spacer _gaps_m" style="--MI_SPACER-w: 400px;">
	<MkLoading v-if="!ready && !failed"/>
	<template v-if="failed"><div>{{ i18n.ts.error }}</div><MkButton @click="load">{{ i18n.ts.retry }}</MkButton></template>
	<template v-if="ready">
		<MkCaptcha v-if="instance.enableHcaptcha" v-model="responses['hcaptcha-response']" provider="hcaptcha" :sitekey="instance.hcaptchaSiteKey"/>
		<MkCaptcha v-if="instance.enableMcaptcha" v-model="responses['m-captcha-response']" provider="mcaptcha" :sitekey="instance.mcaptchaSiteKey" :instanceUrl="instance.mcaptchaInstanceUrl"/>
		<MkCaptcha v-if="instance.enableRecaptcha" v-model="responses['g-recaptcha-response']" provider="recaptcha" :sitekey="instance.recaptchaSiteKey"/>
		<MkCaptcha v-if="instance.enableTurnstile" v-model="responses['turnstile-response']" provider="turnstile" :sitekey="instance.turnstileSiteKey"/>
		<MkCaptcha v-if="instance.enableTestcaptcha" v-model="responses['testcaptcha-response']" provider="testcaptcha" :sitekey="null"/>
		<MkButton primary :disabled="!complete" @click="finish">{{ i18n.ts.continue }}</MkButton>
	</template>
</div>
</template>

<script lang="ts" setup>
import { computed, onMounted, ref } from 'vue';
import type { CaptchaResponses } from '@/utility/signup-captcha.js';
import MkCaptcha from '@/components/MkCaptcha.vue';
import MkButton from '@/components/MkButton.vue';
import { fetchInstance, instance } from '@/instance.js';
import { i18n } from '@/i18n.js';
import { hasAllCaptchaResponses } from '@/utility/signup-captcha.js';

const props = defineProps<{ nonce?: string }>();
const ready = ref(false);
const failed = ref(false);
const responses = ref<CaptchaResponses>({});
const complete = computed(() => ready.value && hasAllCaptchaResponses(instance, responses.value));

async function load() {
	failed.value = false;
	ready.value = false;
	responses.value = {};
	try { await fetchInstance(true); ready.value = true; } catch { failed.value = true; }
}

function finish() {
	if (!complete.value || !props.nonce) return;
	const bridge = (window as Window & { CaptRawCaptcha?: { postMessage: (message: string) => void } }).CaptRawCaptcha;
	bridge?.postMessage(JSON.stringify({ type: 'captcha', nonce: props.nonce, responses: responses.value }));
}

onMounted(load);
</script>
