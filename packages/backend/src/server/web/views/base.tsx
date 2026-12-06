/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { comment, defaultDescription } from '@/server/web/views/_.js';
import { Splash } from '@/server/web/views/_splash.js';
import type { CommonProps } from '@/server/web/views/_.js';
import type { PropsWithChildren, Children } from '@kitajs/html';

export type SeoRecentNote = {
	url: string;
	title: string;
	excerpt?: string;
	authorUrl: string;
	authorName: string;
	publishedAt: string;
	tags: string[];
};

function serializeJsonLd(data: Record<string, unknown>): string {
	return JSON.stringify(data)
		.replace(/</g, '\\u003c')
		.replace(/>/g, '\\u003e')
		.replace(/&/g, '\\u0026')
		.replace(/\u2028/g, '\\u2028')
		.replace(/\u2029/g, '\\u2029');
}

export function Layout(props: PropsWithChildren<CommonProps<{
	title?: string;
	noindex?: boolean;
	desc?: string;
	img?: string;
	serverErrorImageUrl?: string;
	infoImageUrl?: string;
	notFoundImageUrl?: string;
	metaJson?: string;
	clientCtxJson?: string;
	seoCanonicalUrl?: string;
	seoHeading?: string;
	seoText?: string;
	seoJsonLd?: Record<string, unknown>;
	seoRecentNotes?: SeoRecentNote[];
	seoRecentHeading?: string;
	seoLinks?: Array<{ url: string; label: string }>;

	titleSlot?: Children;
	descSlot?: Children;
	metaSlot?: Children;
	ogSlot?: Children;
	seoSlot?: Children;
}>>) {
	const now = Date.now();

	// 変数名をsafeで始めることでエラーをスキップ
	const safeMetaJson = props.metaJson;
	const safeClientCtxJson = props.clientCtxJson;

	return (
		<>
			{'<!DOCTYPE html>'}
			{comment}
			<html lang="zh-CN">
				<head>
					<meta charset="UTF-8" />
					<meta name="application-name" content={props.instanceName || 'CaptRAW'} />
					<meta name="referer" content="origin" />
					<meta name="theme-color" content={props.themeColor ?? '#86b300'} />
					<meta name="theme-color-orig" content={props.themeColor ?? '#86b300'} />
					<meta property="og:site_name" content={props.instanceName || 'CaptRAW'} />
					<meta property="og:locale" content="zh_CN" />
					<meta property="instance_url" content={props.instanceUrl} />
					<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />
					<meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no" />
					<meta name="baidu-site-verification" content="codeva-bBD6wfh0YO" />
					<link rel="icon" href={props.icon || '/favicon.ico'} />
					<link rel="apple-touch-icon" href={props.appleTouchIcon || '/apple-touch-icon.png'} />
					<link rel="manifest" href="/manifest.json" />
					<link rel="search" type="application/opensearchdescription+xml" title={props.title || 'Misskey'} href={`${props.config.url}/opensearch.xml`} />
					{props.serverErrorImageUrl != null ? <link rel="prefetch" as="image" href={props.serverErrorImageUrl} /> : null}
					{props.infoImageUrl != null ? <link rel="prefetch" as="image" href={props.infoImageUrl} /> : null}
					{props.notFoundImageUrl != null ? <link rel="prefetch" as="image" href={props.notFoundImageUrl} /> : null}

					{props.frontendViteFiles == null ? <script type="module" src="/vite/@vite/client"></script> : null}

					{(props.frontendViteFiles?.css ?? []).map((href) => (
						<link rel="stylesheet" href={`/vite/${href}`} />
					))}

					{props.titleSlot ?? <title safe>{props.title || 'Misskey'}</title>}

					{props.noindex ? <meta name="robots" content="noindex" /> : null}

					{props.descSlot ?? (props.desc != null ? <meta name="description" content={props.desc || defaultDescription} /> : null)}
					{props.seoCanonicalUrl != null ? <link rel="canonical" href={props.seoCanonicalUrl} /> : null}
					{props.seoJsonLd != null ? <script type="application/ld+json">{serializeJsonLd(props.seoJsonLd)}</script> : null}

					{props.metaSlot}

					{props.ogSlot ?? (
						<>
							<meta property="og:title" content={props.title || 'Misskey'} />
							<meta property="og:description" content={props.desc || defaultDescription} />
							{props.img != null ? <meta property="og:image" content={props.img} /> : null}
							<meta property="twitter:card" content="summary" />
						</>
					)}

					{props.frontendBootloaderCss != null ? <style safe>{props.frontendBootloaderCss}</style> : <link rel="stylesheet" href="/vite/loader/style.css" />}

					<script>
						const VERSION = '{props.version}';
						const CLIENT_ENTRY = {JSON.stringify(props.frontendViteFiles?.entryJs ?? null)};
						const LANGS = {JSON.stringify(props.langs)};
					</script>

					{safeMetaJson != null ? <script type="application/json" id="misskey_meta" data-generated-at={now}>{safeMetaJson}</script> : null}
					{safeClientCtxJson != null ? <script type="application/json" id="misskey_clientCtx" data-generated-at={now}>{safeClientCtxJson}</script> : null}

					{props.frontendBootloaderJs != null ? <script>{props.frontendBootloaderJs}</script> : <script src="/vite/loader/boot.js"></script>}
				</head>
				<body>
					<noscript>
						<style>
							{'#splash { display: none !important; } html, body { height: auto !important; min-height: 100%; overflow: auto !important; } #misskey_app { display: none !important; } #seo-fallback { max-width: 50rem; margin: 2rem auto; padding: 1rem; color: #1f2328; font-family: system-ui, sans-serif; line-height: 1.6; } #seo-fallback p { white-space: pre-wrap; overflow-wrap: anywhere; } #seo-fallback img { display: block; height: auto; max-width: 100%; } #seo-fallback figure { margin: 1rem 0; }'}
						</style>
						<p>开启 JavaScript 后可继续使用社区互动功能。 Please turn on your JavaScript.</p>
						{props.seoHeading != null ? (
							<main id="seo-fallback" lang="zh-CN">
								<article>
									<h1 safe>{props.seoHeading}</h1>
									{props.seoText != null ? <p safe>{props.seoText}</p> : null}
									{props.seoRecentNotes != null && props.seoRecentNotes.length > 0 ? (
										<section aria-labelledby="seo-recent-notes-heading">
											<h2 id="seo-recent-notes-heading" safe>{props.seoRecentHeading ?? '近期摄影作品与拍摄记录'}</h2>
											<ul>
												{props.seoRecentNotes.map(note => (
													<li>
														<article>
															<h3><a href={note.url} safe>{note.title}</a></h3>
															{note.excerpt ? <p safe>{note.excerpt}</p> : null}
															<p>
																<a href={note.authorUrl} safe>{note.authorName}</a>
																{' · '}
																<time datetime={note.publishedAt}>{note.publishedAt.slice(0, 10)}</time>
															</p>
															{note.tags.length > 0 ? (
																<ul aria-label="标签">
																	{note.tags.map(tag => <li><span safe>#{tag}</span></li>)}
																</ul>
															) : null}
														</article>
													</li>
												))}
											</ul>
										</section>
									) : null}
									{props.seoLinks != null && props.seoLinks.length > 0 ? (
										<nav aria-label="继续浏览">
											<ul>
												{props.seoLinks.map(link => <li><a href={link.url} safe>{link.label}</a></li>)}
											</ul>
										</nav>
									) : null}
								</article>
							</main>
						) : null}
						{props.seoSlot}
					</noscript>
					<Splash icon={props.icon} alt={props.instanceName || 'CaptRAW 写真部'} />
					{props.children}
				</body>
			</html>
		</>
	);
}

export { Layout as BasePage };

