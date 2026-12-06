/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Packed } from '@/misc/json-schema.js';
import type { MiUserProfile } from '@/models/UserProfile.js';
import type { CommonProps } from '@/server/web/views/_.js';
import { Layout } from '@/server/web/views/base.js';

type SeoPageBlock = {
	kind: 'heading' | 'text';
	text: string;
	level?: number;
};

function collectSeoPageBlocks(blocks: readonly unknown[], level = 2): SeoPageBlock[] {
	const result: SeoPageBlock[] = [];

	for (const block of blocks) {
		if (block == null || typeof block !== 'object') continue;
		const value = block as { type?: unknown; title?: unknown; text?: unknown; children?: unknown };

		if (value.type === 'section') {
			if (typeof value.title === 'string' && value.title.trim() !== '') {
				result.push({ kind: 'heading', text: value.title, level });
			}
			if (Array.isArray(value.children)) {
				result.push(...collectSeoPageBlocks(value.children, Math.min(level + 1, 4)));
			}
		} else if (value.type === 'text' && typeof value.text === 'string' && value.text.trim() !== '') {
			result.push({ kind: 'text', text: value.text });
		}
	}

	return result;
}

export function getPageSeoText(content: readonly unknown[]): string {
	return collectSeoPageBlocks(content)
		.filter(block => block.kind === 'text')
		.map(block => block.text)
		.join('\n\n')
		.trim();
}

export function isPageSeoIndexable(page: Packed<'Page'>, profile: MiUserProfile): boolean {
	const title = page.title.trim() || page.name;
	const searchableText = [page.summary, getPageSeoText(page.content)]
		.map(text => text?.replace(/\s+/g, ' ').trim() ?? '')
		.filter(text => text !== '')
		.join(' ');

	return page.user.host == null &&
		!page.user.requireSigninToViewContents &&
		!profile.noCrawle &&
		Array.from(title).length >= 3 &&
		Array.from(searchableText).length >= 40;
}

function collectSeoPageImageIds(blocks: readonly unknown[]): Set<string> {
	const imageIds = new Set<string>();

	for (const block of blocks) {
		if (block == null || typeof block !== 'object') continue;
		const value = block as { type?: unknown; fileId?: unknown; children?: unknown };
		if (value.type === 'image' && typeof value.fileId === 'string') imageIds.add(value.fileId);
		if (Array.isArray(value.children)) {
			for (const imageId of collectSeoPageImageIds(value.children)) imageIds.add(imageId);
		}
	}

	return imageIds;
}

export function PagePage(props: CommonProps<{
	page: Packed<'Page'>;
	profile: MiUserProfile;
}>) {
	const title = props.page.title.trim() || props.page.name;
	const authorName = props.page.user.name?.trim();
	const displayAuthorName = authorName != null && authorName.length > 0 ? authorName : `@${props.page.user.username}`;
	const canonicalUrl = `${props.config.url}/@${encodeURIComponent(props.page.user.username)}/pages/${encodeURIComponent(props.page.name)}`;
	const authorUrl = `${props.config.url}/@${encodeURIComponent(props.page.user.username)}`;
	const pageBlocks = collectSeoPageBlocks(props.page.content);
	const pageText = getPageSeoText(props.page.content);
	const pageSummary = props.page.summary?.trim();
	const descriptionSource = pageSummary != null && pageSummary.length > 0 ? pageSummary : pageText.replace(/\s+/g, ' ').trim();
	const descriptionCharacters = Array.from(descriptionSource);
	const description = descriptionCharacters.length > 160
		? `${descriptionCharacters.slice(0, 159).join('')}…`
		: descriptionCharacters.length > 0 ? descriptionSource : undefined;
	const imageIds = collectSeoPageImageIds(props.page.content);
	const images = [
		...(props.page.eyeCatchingImage ? [props.page.eyeCatchingImage] : []),
		...props.page.attachedFiles.filter(file => imageIds.has(file.id)),
	].filter((file, index, all) => file.type.startsWith('image/') && !file.isSensitive && all.findIndex(item => item.id === file.id) === index);
	const isIndexable = isPageSeoIndexable(props.page, props.profile);
	const seoJsonLd = isIndexable ? {
		'@context': 'https://schema.org',
		'@type': 'WebPage',
		'@id': `${canonicalUrl}#webpage`,
		url: canonicalUrl,
		name: title,
		...(description ? { description } : {}),
		datePublished: props.page.createdAt,
		dateModified: props.page.updatedAt,
		mainEntityOfPage: canonicalUrl,
		author: {
			'@type': 'Person',
			name: displayAuthorName,
			url: authorUrl,
		},
		...(pageText ? { text: pageText } : {}),
		...(images.length > 0 ? {
			image: images.map((image, index) => ({
				'@type': 'ImageObject',
				contentUrl: image.url,
				...(image.comment?.trim() ? { caption: image.comment.trim() } : {}),
				...(image.properties.width != null ? { width: image.properties.width } : {}),
				...(image.properties.height != null ? { height: image.properties.height } : {}),
				...(index === 0 ? { representativeOfPage: true } : {}),
			})),
		} : {}),
	} : undefined;

	function ogBlock() {
		return (
			<>
				<meta property="og:type" content="article" />
				<meta property="og:title" content={title} />
				{description != null ? <meta property="og:description" content={description} /> : null}
				<meta property="og:url" content={canonicalUrl} />
				{props.page.eyeCatchingImage != null && !props.page.eyeCatchingImage.isSensitive ? (
					<>
						<meta property="og:image" content={props.page.eyeCatchingImage.thumbnailUrl ?? props.page.eyeCatchingImage.url} />
						<meta property="twitter:card" content="summary_large_image" />
					</>
				) : props.page.user.avatarUrl ? (
					<>
						<meta property="og:image" content={props.page.user.avatarUrl} />
						<meta property="twitter:card" content="summary" />
					</>
				) : null}
			</>
		);
	}

	function metaBlock() {
		return (
			<>
				{!isIndexable ? <meta name="robots" content="noindex" /> : null}
				<link rel="canonical" href={canonicalUrl} />
				{props.profile.preventAiLearning ? (
					<>
						<meta name="robots" content="noimageai" />
						<meta name="robots" content="noai" />
					</>
				) : null}
				<meta name="misskey:user-username" content={props.page.user.username} />
				<meta name="misskey:user-id" content={props.page.user.id} />
				<meta name="misskey:page-id" content={props.page.id} />
			</>
		);
	}

	return (
		<Layout
			{...props}
			title={`${title} | ${props.instanceName}`}
			desc={description}
			metaSlot={metaBlock()}
			ogSlot={ogBlock()}
			seoJsonLd={seoJsonLd}
			seoSlot={isIndexable ? (
				<main id="seo-fallback">
					<article>
						<header>
							<h1 safe>{title}</h1>
							<p>
								<a href={authorUrl}><span safe>{displayAuthorName}</span></a>
								{' · '}
								<time datetime={props.page.updatedAt} safe>{props.page.updatedAt}</time>
							</p>
							{description ? <p safe>{description}</p> : null}
						</header>
						{pageBlocks.map(block => block.kind === 'heading'
							? block.level === 2 ? <h2 safe>{block.text}</h2> : block.level === 3 ? <h3 safe>{block.text}</h3> : <h4 safe>{block.text}</h4>
							: <p safe>{block.text}</p>)}
						{images.map((image, index) => (
							<figure>
								<a href={image.url}>
									<img
										src={image.thumbnailUrl ?? image.url}
										alt={image.comment?.trim() || `${title} 插图 ${index + 1}`}
										loading="lazy"
										width={image.properties.width}
										height={image.properties.height}
									/>
								</a>
								{image.comment?.trim() ? <figcaption safe>{image.comment.trim()}</figcaption> : null}
							</figure>
						))}
					</article>
				</main>
			) : undefined}
		>
		</Layout>
	);
}
