/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Packed } from '@/misc/json-schema.js';
import type { MiUserProfile } from '@/models/UserProfile.js';
import type { CommonProps } from '@/server/web/views/_.js';
import { Layout, type SeoRecentNote } from '@/server/web/views/base.js';

export function UserPage(props: CommonProps<{
	user: Packed<'UserDetailed'>;
	profile: MiUserProfile;
	seoNotes: SeoRecentNote[];
	sub?: string;
}>) {
	const title = props.user.name ? `${props.user.name} (@${props.user.username}${props.user.host ? `@${props.user.host}` : ''})` : `@${props.user.username}${props.user.host ? `@${props.user.host}` : ''}`;
	const canonicalUrl = `${props.config.url}/@${encodeURIComponent(props.user.username)}${props.user.host ? `@${props.user.host}` : ''}`;
	const descriptionSource = props.user.description?.replace(/\s+/g, ' ').trim() ||
		(props.seoNotes[0]?.excerpt ? `近期摄影作品与拍摄记录：${props.seoNotes[0].excerpt}` : undefined);
	const descriptionCharacters = Array.from(descriptionSource ?? '');
	const description = descriptionSource == null
		? undefined
		: descriptionCharacters.length > 160
			? `${descriptionCharacters.slice(0, 159).join('')}…`
			: descriptionSource;
	const hasIndexableContent =
		(description != null && Array.from(description.replace(/\s+/g, ' ').trim()).length >= 20) ||
		props.seoNotes.length > 0;
	const me = props.profile.fields
		? props.profile.fields
			.filter(field => field.value != null && field.value.match(/^https?:/))
			.map(field => field.value)
		: [];
	const isIndexableProfile =
		props.user.host == null &&
		!props.profile.noCrawle &&
		!props.user.requireSigninToViewContents &&
		props.sub == null &&
		hasIndexableContent;
	const seoJsonLd = isIndexableProfile ? {
		'@context': 'https://schema.org',
		'@type': 'ProfilePage',
		mainEntity: {
			'@id': `${canonicalUrl}#person`,
			'@type': 'Person',
			name: props.user.name?.trim() || `@${props.user.username}`,
			alternateName: props.user.username,
			identifier: props.user.id,
			url: canonicalUrl,
			...(description ? { description } : {}),
			...(me.length > 0 ? { sameAs: me } : {}),
		},
	} : undefined;

	function ogBlock() {
		return (
			<>
				<meta property="og:type" content="blog" />
				<meta property="og:title" content={title} />
				{description != null ? <meta property="og:description" content={description} /> : null}
				<meta property="og:url" content={`${props.config.url}/@${props.user.username}`} />
				<meta property="og:image" content={props.user.avatarUrl} />
				<meta property="twitter:card" content="summary" />
			</>
		);
	}

	function metaBlock() {
		return (
			<>
				{!isIndexableProfile ? <meta name="robots" content="noindex" /> : null}
				<link rel="canonical" href={canonicalUrl} />
				{props.profile.preventAiLearning ? (
					<>
						<meta name="robots" content="noimageai" />
						<meta name="robots" content="noai" />
					</>
				) : null}
				<meta name="misskey:user-username" content={props.user.username} />
				<meta name="misskey:user-id" content={props.user.id} />

				{props.sub == null && props.federationEnabled ? (
					<>
						{props.user.host == null ? <link rel="alternate" type="application/activity+json" href={`${props.config.url}/users/${props.user.id}`} /> : null}
						{props.user.uri != null ? <link rel="alternate" type="application/activity+json" href={props.user.uri} /> : null}
						{props.profile.url != null ? <link rel="alternate" type="text/html" href={props.profile.url} /> : null}
					</>
				) : null}

				{me.map((url) => (
					<link rel="me" href={url} />
				))}
			</>
		);
	}

	return (
		<Layout
			{...props}
			title={`${props.user.name || props.user.username} (@${props.user.username}) | ${props.instanceName}`}
			desc={description}
			metaSlot={metaBlock()}
			ogSlot={ogBlock()}
			seoJsonLd={seoJsonLd}
			seoSlot={isIndexableProfile ? (
				<main id="seo-fallback" lang="zh-CN">
					<article>
						{props.user.avatarUrl != null ? <img src={props.user.avatarUrl} alt={`${title} 的头像`} width="96" height="96" /> : null}
						<h1 safe>{title}</h1>
						{description ? <p safe>{description}</p> : null}
						{props.seoNotes.length > 0 ? (
							<section aria-labelledby="seo-profile-notes-heading">
								<h2 id="seo-profile-notes-heading">近期原创摄影作品与拍摄记录</h2>
								<ul>
									{props.seoNotes.map(note => (
										<li>
											<article>
												<h3><a href={note.url} safe>{note.title}</a></h3>
												{note.excerpt ? <p safe>{note.excerpt}</p> : null}
												<p>
													<time datetime={note.publishedAt}>{note.publishedAt.slice(0, 10)}</time>
													{note.tags.length > 0 ? ` · ${note.tags.map(tag => `#${tag}`).join(' ')}` : null}
												</p>
											</article>
										</li>
									))}
								</ul>
							</section>
						) : null}
					</article>
				</main>
			) : undefined}
		>
		</Layout>
	);
}
