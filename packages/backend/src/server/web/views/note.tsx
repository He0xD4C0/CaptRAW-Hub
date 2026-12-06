/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Packed } from '@/misc/json-schema.js';
import type { MiUserProfile } from '@/models/UserProfile.js';
import type { CommonProps } from '@/server/web/views/_.js';
import { Layout } from '@/server/web/views/base.js';
import { isRenotePacked } from '@/misc/is-renote.js';
import { getNoteSummary } from '@/misc/get-note-summary.js';

export function NotePage(props: CommonProps<{
	note: Packed<'Note'>;
	profile: MiUserProfile;
}>) {
	const authorName = props.note.user.name?.trim() || `@${props.note.user.username}`;
	const authorTitle = `${authorName} (@${props.note.user.username}${props.note.user.host ? `@${props.note.user.host}` : ''})`;
	const isRenote = isRenotePacked(props.note);
	const images = (props.note.files ?? []).filter(f => f.type.startsWith('image/'));
	const videos = (props.note.files ?? []).filter(f => f.type.startsWith('video/'));
	const isSensitiveChannel = props.note.channel?.isSensitive === true;
	const publicImages = !isSensitiveChannel && props.note.cw == null && !props.note.isHidden && !isRenote && props.note.deletedAt == null
		? images.filter(image => !image.isSensitive)
		: [];
	const publicVideos = !isSensitiveChannel && props.note.cw == null && !props.note.isHidden && !isRenote && props.note.deletedAt == null
		? videos.filter(video => !video.isSensitive)
		: [];
	const summary = getNoteSummary(props.note);
	const canonicalUrl = `${props.config.url}/notes/${props.note.id}`;
	const tags = !isSensitiveChannel && props.note.cw == null
		? (props.note.tags ?? []).filter(tag => tag.trim() !== '').slice(0, 8)
		: [];
	const visibleText = isSensitiveChannel ? '' : props.note.cw != null ? props.note.cw.trim() : props.note.text?.trim() ?? '';
	const visibleTextLength = Array.from(visibleText.replace(/\s+/g, ' ').trim()).length;
	const mediaCaptions = publicImages.map(image => image.comment?.replace(/\s+/g, ' ').trim()).filter((comment): comment is string => comment != null && comment !== '');
	const mediaCaption = mediaCaptions[0] ?? '';
	const searchText = [visibleText, ...mediaCaptions].filter(text => text !== '').join(' ');
	const hasIndexableContent = Array.from(searchText).length >= 40;
	const dateLabel = props.note.createdAt.slice(0, 10);
	const titleSource = visibleTextLength >= 40
		? visibleText
		: [visibleText, mediaCaption].filter(text => text !== '').join('｜') || (tags.length > 0 ? `摄影作品：${tags.slice(0, 3).map(tag => `#${tag}`).join(' ')}` : '');
	const normalizedTitleSource = titleSource.replace(/\s+/g, ' ').trim();
	const titleCharacters = Array.from(normalizedTitleSource);
	const titleExcerpt = `${titleCharacters.slice(0, 64).join('')}${titleCharacters.length > 64 ? '…' : ''}`;
	const title = `${titleExcerpt || (publicImages.length > 0 ? `摄影作品 ${dateLabel}` : `动态 ${dateLabel}`)}｜${authorTitle}`;
	const descriptionSource = isSensitiveChannel
		? `${authorTitle} 于 ${dateLabel} 发布的动态。`
		: searchText || (
			images.length > 0
				? `${authorTitle} 于 ${dateLabel} 分享的摄影作品。`
				: summary || `${authorTitle} 于 ${dateLabel} 发布的公开动态。`
		);
	const descriptionCharacters = Array.from(descriptionSource);
	const description = `${descriptionCharacters.slice(0, 160).join('')}${descriptionCharacters.length > 160 ? '…' : ''}`;
	const authorUrl = `${props.config.url}/@${encodeURIComponent(props.note.user.username)}`;
	const authorId = `${authorUrl}#person`;
	const noindex =
		props.note.user.host != null ||
		props.note.visibility !== 'public' ||
		isSensitiveChannel ||
		props.note.user.requireSigninToViewContents ||
		isRenote ||
		props.note.replyId != null ||
		props.note.cw != null ||
		props.profile.noCrawle ||
		props.note.isHidden ||
		props.note.deletedAt != null ||
		!hasIndexableContent;
	const structuredImages = publicImages.map(image => {
		const caption = image.comment?.trim();
		return {
			'@type': 'ImageObject',
			contentUrl: image.url,
			...(caption ? { caption } : {}),
			...(image.properties.width != null ? { width: image.properties.width } : {}),
			...(image.properties.height != null ? { height: image.properties.height } : {}),
			uploadDate: props.note.createdAt,
			author: {
				'@id': authorId,
				'@type': 'Person',
				name: authorName,
				url: authorUrl,
			},
		};
	});
	const seoJsonLd = !noindex && (visibleText !== '' || structuredImages.length > 0) ? {
		'@context': 'https://schema.org',
		'@type': 'SocialMediaPosting',
		'@id': `${canonicalUrl}#post`,
		url: canonicalUrl,
		mainEntityOfPage: canonicalUrl,
		datePublished: props.note.createdAt,
		...(tags.length > 0 ? { keywords: tags } : {}),
		author: {
			'@id': authorId,
			'@type': 'Person',
			name: authorName,
			alternateName: props.note.user.username,
			url: authorUrl,
		},
		...(visibleText !== '' ? { text: visibleText } : {}),
		...(structuredImages.length > 0 ? { image: structuredImages } : {}),
	} : undefined;

	function ogBlock() {
		return (
			<>
				<meta property="og:type" content="article" />
				<meta property="og:title" content={title} />
				<meta property="og:description" content={description} />
				<meta property="og:url" content={`${props.config.url}/notes/${props.note.id}`} />
				{publicVideos.map(video => (
					<>
						<meta property="og:video:url" content={video.url} />
						<meta property="og:video:secure_url" content={video.url} />
						<meta property="og:video:type" content={video.type} />
						{video.thumbnailUrl ? <meta property="og:video:image" content={video.thumbnailUrl} /> : null}
						{video.properties.width != null ? <meta property="og:video:width" content={video.properties.width.toString()} /> : null}
						{video.properties.height != null ? <meta property="og:video:height" content={video.properties.height.toString()} /> : null}
					</>
				))}
				{publicImages.length > 0 ? (
					<>
						<meta property="twitter:card" content="summary_large_image" />
						{publicImages.map(image => (
							<>
								<meta property="og:image" content={image.url} />
								{image.properties.width != null ? <meta property="og:image:width" content={image.properties.width.toString()} /> : null}
								{image.properties.height != null ? <meta property="og:image:height" content={image.properties.height.toString()} /> : null}
							</>
						))}
					</>
				) : (
					<>
						<meta property="twitter:card" content="summary" />
						<meta property="og:image" content={props.note.user.avatarUrl} />
					</>
				)}
			</>
		);
	}

	function metaBlock() {
		return (
			<>
				{noindex ? <meta name="robots" content="noindex" /> : null}
				<link rel="canonical" href={canonicalUrl} />
				{props.profile.preventAiLearning ? (
					<>
						<meta name="robots" content="noimageai" />
						<meta name="robots" content="noai" />
					</>
				) : null}
				<meta name="misskey:user-username" content={props.note.user.username} />
				<meta name="misskey:user-id" content={props.note.user.id} />
				<meta name="misskey:note-id" content={props.note.id} />

				{props.federationEnabled ? (
					<>
						{props.note.user.host == null ? <link rel="alternate" type="application/activity+json" href={`${props.config.url}/notes/${props.note.id}`} /> : null}
						{props.note.uri != null ? <link rel="alternate" type="application/activity+json" href={props.note.uri} /> : null}
					</>
				) : null}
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
			seoSlot={!noindex ? (
				<main id="seo-fallback" lang="zh-CN">
					<article>
						<header>
							<h1 safe>{title}</h1>
							<p>
								<a href={authorUrl}><span safe>{authorTitle}</span></a>
								{' · '}
								<time datetime={props.note.createdAt} safe>{props.note.createdAt}</time>
							</p>
						</header>
						{visibleText !== '' ? <p safe>{visibleText}</p> : null}
						{tags.length > 0 ? (
							<ul aria-label="摄影标签">
								{tags.map(tag => <li><a href={`/tags/${encodeURIComponent(tag)}`}><span safe>#{tag}</span></a></li>)}
							</ul>
						) : null}
						{publicImages.map((image, index) => (
							<figure>
								<a href={image.url}>
									<img
										src={image.thumbnailUrl ?? image.url}
										alt={image.comment?.trim() || visibleText || `${authorTitle} 分享的照片 ${index + 1}`}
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
		></Layout>
	);
}
