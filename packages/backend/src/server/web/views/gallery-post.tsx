/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Packed } from '@/misc/json-schema.js';
import type { MiUserProfile } from '@/models/UserProfile.js';
import type { CommonProps } from '@/server/web/views/_.js';
import { Layout } from '@/server/web/views/base.js';

export function GalleryPostPage(props: CommonProps<{
	galleryPost: Packed<'GalleryPost'>;
	profile: MiUserProfile;
	indexable: boolean;
}>) {
	const galleryPost = props.galleryPost;
	const displayName = galleryPost.user.name?.trim();
	const authorName = displayName != null && displayName.length > 0 ? displayName : `@${galleryPost.user.username}`;
	const authorTitle = `${authorName} (@${galleryPost.user.username}${galleryPost.user.host ? `@${galleryPost.user.host}` : ''})`;
	const authorUrl = `${props.config.url}/@${encodeURIComponent(galleryPost.user.username)}`;
	const canonicalUrl = `${props.config.url}/gallery/${galleryPost.id}`;
	const titleSource = galleryPost.title.trim();
	const title = titleSource.length > 0 ? titleSource : `摄影作品集｜${authorName}`;
	const images = (galleryPost.files ?? []).filter(file => file.type.startsWith('image/') && !file.isSensitive);
	const tags = galleryPost.tags ?? [];
	const rawDescription = galleryPost.description?.trim();
	const descriptionSource = rawDescription != null && rawDescription.length > 0 ? rawDescription : `${authorTitle} 分享的摄影作品集。`;
	const descriptionCharacters = Array.from(descriptionSource);
	const description = descriptionCharacters.length > 160
		? `${descriptionCharacters.slice(0, 159).join('')}…`
		: descriptionSource;
	const noindex = !props.indexable;
	const firstImage = images[0];
	const seoJsonLd = props.indexable ? {
		'@context': 'https://schema.org',
		'@type': 'ImageGallery',
		'@id': `${canonicalUrl}#gallery`,
		url: canonicalUrl,
		mainEntityOfPage: canonicalUrl,
		name: title,
		...(description ? { description } : {}),
		datePublished: galleryPost.createdAt,
		dateModified: galleryPost.updatedAt,
		...(tags.length > 0 ? { keywords: tags } : {}),
		creator: {
			'@type': 'Person',
			name: authorName,
			url: authorUrl,
		},
		...(images.length > 0 ? { image: images.map(image => ({
			'@type': 'ImageObject',
			contentUrl: image.url,
			...(image.comment?.trim() ? { caption: image.comment.trim() } : {}),
			...(image.properties.width != null ? { width: image.properties.width } : {}),
			...(image.properties.height != null ? { height: image.properties.height } : {}),
		})) } : {}),
	} : undefined;

	function ogBlock() {
		return (
			<>
				<meta property="og:type" content="article" />
				<meta property="og:title" content={title} />
				{description ? <meta property="og:description" content={description} /> : null}
				<meta property="og:url" content={canonicalUrl} />
				{galleryPost.isSensitive && galleryPost.user.avatarUrl ? (
					<>
						<meta property="og:image" content={galleryPost.user.avatarUrl} />
						<meta property="twitter:card" content="summary" />
					</>
				) : null}
				{!galleryPost.isSensitive && images.length > 0 ? (
					<>
						<meta property="og:image" content={firstImage.thumbnailUrl ?? firstImage.url} />
						<meta property="twitter:card" content="summary_large_image" />
					</>
				) : null}
			</>
		);
	}

	function metaBlock() {
		return (
			<>
				{noindex ? <meta name="robots" content="noindex, follow" /> : null}
				<link rel="canonical" href={canonicalUrl} />
				{props.profile.preventAiLearning ? (
					<>
						<meta name="robots" content="noimageai" />
						<meta name="robots" content="noai" />
					</>
				) : null}
				<meta name="misskey:user-username" content={galleryPost.user.username} />
				<meta name="misskey:user-id" content={galleryPost.user.id} />
				<meta name="misskey:gallery-post-id" content={galleryPost.id} />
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
		>
			{props.indexable ? (
				<main id="seo-fallback" lang="zh-CN">
					<article>
						<header>
							<h1 safe>{title}</h1>
							<p>
								<a href={authorUrl}><span safe>{authorTitle}</span></a>
								{' · '}
								<time datetime={galleryPost.createdAt} safe>{galleryPost.createdAt}</time>
							</p>
							{description ? <p safe>{description}</p> : null}
						</header>
						{tags.length > 0 ? (
							<ul aria-label="标签">
								{tags.map(tag => <li><span safe>#{tag}</span></li>)}
							</ul>
						) : null}
						{images.map((image, index) => {
							const caption = image.comment?.trim();
							const alt = caption != null && caption.length > 0 ? caption : `${title} 照片 ${index + 1}`;
							return (
								<figure>
									<img
										src={image.thumbnailUrl ?? image.url}
										alt={alt}
										loading="lazy"
										width={image.properties.width}
										height={image.properties.height}
									/>
									{caption != null && caption.length > 0 ? <figcaption safe>{caption}</figcaption> : null}
								</figure>
							);
						})}
					</article>
				</main>
			) : undefined}
		</Layout>
	);
}
