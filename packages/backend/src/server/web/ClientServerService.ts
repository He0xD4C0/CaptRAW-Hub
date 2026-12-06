/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import ms from 'ms';
import sharp from 'sharp';
import { ArrayContains, In, IsNull, MoreThan } from 'typeorm';
import fastifyStatic from '@fastify/static';
import vary from 'vary';
import type { Config } from '@/config.js';
import { DI } from '@/di-symbols.js';
import * as Acct from '@/misc/acct.js';
import { UserEntityService } from '@/core/entities/UserEntityService.js';
import { NoteEntityService } from '@/core/entities/NoteEntityService.js';
import { PageEntityService } from '@/core/entities/PageEntityService.js';
import { GalleryPostEntityService } from '@/core/entities/GalleryPostEntityService.js';
import { ClipEntityService } from '@/core/entities/ClipEntityService.js';
import { ChannelEntityService } from '@/core/entities/ChannelEntityService.js';
import type {
	AnnouncementsRepository,
	ChannelsRepository,
	ClipsRepository,
	DriveFilesRepository,
	FlashsRepository,
	GalleryPostsRepository,
	MiMeta,
	NotesRepository,
	PagesRepository,
	ReversiGamesRepository,
	UserProfilesRepository,
	UsersRepository,
} from '@/models/_.js';
import type { MiUser } from '@/models/User.js';
import type Logger from '@/logger.js';
import { handleRequestRedirectToOmitSearch } from '@/misc/fastify-hook-handlers.js';
import { htmlSafeJsonStringify } from '@/misc/json-stringify-html-safe.js';
import { normalizeTag } from '@/misc/normalize-tag.js';
import { shouldHideNoteByTime } from '@/misc/should-hide-note-by-time.js';
import { bindThis } from '@/decorators.js';
import { FlashEntityService } from '@/core/entities/FlashEntityService.js';
import { ReversiGameEntityService } from '@/core/entities/ReversiGameEntityService.js';
import { AnnouncementEntityService } from '@/core/entities/AnnouncementEntityService.js';
import { IdService } from '@/core/IdService.js';
import { escapeValue } from '@/misc/prelude/xml.js';
import { FeedService } from './FeedService.js';
import { UrlPreviewService } from './UrlPreviewService.js';
import { ClientLoggerService } from './ClientLoggerService.js';
import { HtmlTemplateService } from './HtmlTemplateService.js';

import { BasePage, type SeoRecentNote } from './views/base.js';
import { htmlToPlainText } from '@/misc/html-to-plain-text.js';
import { UserPage } from './views/user.js';
import { NotePage } from './views/note.js';
import { getPageSeoText, isPageSeoIndexable, PagePage } from './views/page.js';
import { ClipPage } from './views/clip.js';
import { FlashPage } from './views/flash.js';
import { GalleryPostPage } from './views/gallery-post.js';
import { ChannelPage } from './views/channel.js';
import { ReversiGamePage } from './views/reversi-game.js';
import { AnnouncementPage } from './views/announcement.js';
import { BaseEmbed } from './views/base-embed.js';
import { InfoCardPage } from './views/info-card.js';
import { BiosPage } from './views/bios.js';
import { CliPage } from './views/cli.js';
import { FlushPage } from './views/flush.js';
import { ErrorPage } from './views/error.js';

import type { FastifyError, FastifyInstance, FastifyPluginOptions, FastifyReply } from 'fastify';

@Injectable()
export class ClientServerService {
	private readonly staticAssets: string;
	private readonly clientAssets: string;
	private readonly assets: string;
	private readonly swAssets: string;
	private readonly fluentEmojiDir: string;
	private readonly twemojiDir: string;
	private readonly frontendViteOut: string;
	private readonly frontendEmbedViteOut: string;
	private readonly tarball: string;
	private sitemapCache: { body: string; at: number } | null = null;
	private homepageSeoNotesCache: { notes: SeoRecentNote[]; at: number } | null = null;
	private gallerySeoNotesCache: { notes: SeoRecentNote[]; at: number } | null = null;
	private readonly tagSeoNotesCache = new Map<string, { notes: SeoRecentNote[]; at: number }>();

	constructor(
		@Inject(DI.config)
		private config: Config,

		@Inject(DI.meta)
		private meta: MiMeta,

		@Inject(DI.usersRepository)
		private usersRepository: UsersRepository,

		@Inject(DI.userProfilesRepository)
		private userProfilesRepository: UserProfilesRepository,

		@Inject(DI.notesRepository)
		private notesRepository: NotesRepository,

		@Inject(DI.driveFilesRepository)
		private driveFilesRepository: DriveFilesRepository,

		@Inject(DI.galleryPostsRepository)
		private galleryPostsRepository: GalleryPostsRepository,

		@Inject(DI.channelsRepository)
		private channelsRepository: ChannelsRepository,

		@Inject(DI.clipsRepository)
		private clipsRepository: ClipsRepository,

		@Inject(DI.pagesRepository)
		private pagesRepository: PagesRepository,

		@Inject(DI.flashsRepository)
		private flashsRepository: FlashsRepository,

		@Inject(DI.reversiGamesRepository)
		private reversiGamesRepository: ReversiGamesRepository,

		@Inject(DI.announcementsRepository)
		private announcementsRepository: AnnouncementsRepository,

		private flashEntityService: FlashEntityService,
		private userEntityService: UserEntityService,
		private noteEntityService: NoteEntityService,
		private pageEntityService: PageEntityService,
		private galleryPostEntityService: GalleryPostEntityService,
		private clipEntityService: ClipEntityService,
		private channelEntityService: ChannelEntityService,
		private reversiGameEntityService: ReversiGameEntityService,
		private announcementEntityService: AnnouncementEntityService,
		private urlPreviewService: UrlPreviewService,
		private feedService: FeedService,
		private htmlTemplateService: HtmlTemplateService,
		private clientLoggerService: ClientLoggerService,
		private idService: IdService,
	) {
		//this.createServer = this.createServer.bind(this);
		const backendRootdir = resolve(this.config.rootDir, 'packages/backend');
		const frontendRootdir = resolve(this.config.rootDir, 'packages/frontend');
		this.staticAssets = resolve(backendRootdir, 'assets');
		this.clientAssets = resolve(frontendRootdir, 'assets');
		this.assets = resolve(this.config.projectBuiltDir, '_frontend_dist_');
		this.swAssets = resolve(this.config.projectBuiltDir, '_sw_dist_');
		this.fluentEmojiDir = resolve(backendRootdir, 'node_modules/@misskey-dev/emoji-assets/built/fluent-emoji');
		this.twemojiDir = resolve(backendRootdir, 'node_modules/@misskey-dev/emoji-assets/built/twemoji');
		this.frontendViteOut = resolve(this.config.projectBuiltDir, '_frontend_vite_');
		this.frontendEmbedViteOut = resolve(this.config.projectBuiltDir, '_frontend_embed_vite_');
		this.tarball = resolve(this.config.projectBuiltDir, 'tarball');
	}

	@bindThis
	private async getSeoNoteImageCaptions(notes: Array<{ id: string; text: string | null; fileIds: string[] }>): Promise<Map<string, string[]>> {
		const notesNeedingCaptions = notes.filter(note =>
			Array.from(note.text?.replace(/\s+/g, ' ').trim() ?? '').length < 40 && note.fileIds.length > 0,
		);
		const fileIds = [...new Set(notesNeedingCaptions.flatMap(note => note.fileIds))];
		const captionsByNoteId = new Map<string, string[]>();
		const captionsByFileId = new Map<string, string>();
		for (let offset = 0; offset < fileIds.length; offset += 5000) {
			const files = await this.driveFilesRepository.find({
				where: { id: In(fileIds.slice(offset, offset + 5000)), isSensitive: false },
				select: { id: true, type: true, comment: true },
			});

			for (const file of files) {
				if (!file.type.startsWith('image/')) continue;
				const caption = file.comment?.replace(/\s+/g, ' ').trim();
				if (caption == null || caption === '') continue;
				captionsByFileId.set(file.id, caption);
			}
		}

		for (const note of notesNeedingCaptions) {
			const captions = [...new Set(note.fileIds)]
				.map(fileId => captionsByFileId.get(fileId))
				.filter((caption): caption is string => caption != null);
			if (captions.length > 0) captionsByNoteId.set(note.id, captions);
		}

		return captionsByNoteId;
	}

	private getSeoNoteSearchText(text: string | null, imageCaptions: string[] = []): string {
		return [text, ...imageCaptions]
			.map(value => value?.replace(/\s+/g, ' ').trim() ?? '')
			.filter(value => value !== '')
			.join(' ');
	}

	@bindThis
	private async getHomepageSeoNotes(tag?: string): Promise<SeoRecentNote[]> {
		const cacheTtl = ms('30 seconds');
		const normalizedTag = tag == null ? null : normalizeTag(tag);
		if (normalizedTag != null && Array.from(normalizedTag).length > 64) return [];

		if (normalizedTag == null && this.homepageSeoNotesCache != null && Date.now() - this.homepageSeoNotesCache.at < cacheTtl) {
			return this.homepageSeoNotesCache.notes;
		}
		if (normalizedTag != null) {
			const cached = this.tagSeoNotesCache.get(normalizedTag);
			if (cached != null && Date.now() - cached.at < cacheTtl) return cached.notes;
		}

		let featuredNotes: SeoRecentNote[] = [];
		if (this.meta.ugcVisibilityForVisitor !== 'none') {
			const candidates = await this.notesRepository.find({
				where: {
					visibility: 'public',
					userHost: IsNull(),
					channelId: IsNull(),
					...(normalizedTag != null ? { tags: ArrayContains([normalizedTag]) } : {}),
					id: MoreThan(this.idService.gen(Date.now() - ms('90 days'))),
					replyId: IsNull(),
					renoteId: IsNull(),
					cw: IsNull(),
					hasPoll: false,
				},
				order: { id: 'DESC' },
				take: 100,
				select: { id: true, userId: true, text: true, tags: true, fileIds: true },
			});

			const candidateUserIds = [...new Set(candidates.map(note => note.userId))];
			if (candidateUserIds.length > 0) {
				const users = await this.usersRepository.find({
					where: {
						id: In(candidateUserIds),
						host: IsNull(),
						isDeleted: false,
						isSuspended: false,
						requireSigninToViewContents: false,
					},
					select: {
						id: true,
						username: true,
						name: true,
						makeNotesHiddenBefore: true,
						makeNotesFollowersOnlyBefore: true,
					},
				});

				const visibleProfiles = users.length > 0
					? await this.userProfilesRepository.find({
						where: { userId: In(users.map(user => user.id)), noCrawle: false, preventAiLearning: false },
						select: { userId: true },
					})
					: [];
				const visibleUserIds = new Set(visibleProfiles.map(profile => profile.userId));
				const imageCaptionsByNoteId = await this.getSeoNoteImageCaptions(candidates.filter(note => visibleUserIds.has(note.userId)));
				const usersById = new Map(users.map(user => [user.id, user]));
				const rankedNotes: Array<{ score: number; note: SeoRecentNote }> = [];

				for (const note of candidates) {
					const author = usersById.get(note.userId);
					if (author == null || !visibleUserIds.has(note.userId)) continue;

					const publishedDate = this.idService.parse(note.id).date;
					if (
						shouldHideNoteByTime(author.makeNotesHiddenBefore, publishedDate) ||
						shouldHideNoteByTime(author.makeNotesFollowersOnlyBefore, publishedDate)
					) continue;

					const text = note.text?.replace(/\s+/g, ' ').trim() ?? '';
					const imageCaptions = imageCaptionsByNoteId.get(note.id) ?? [];
					const searchText = this.getSeoNoteSearchText(text, imageCaptions);
					const searchCharacters = Array.from(searchText);
					const tags = (note.tags ?? []).filter(tag => tag.trim() !== '').slice(0, 4);
					if (searchCharacters.length < 40) continue;

					const titleContext = Array.from(text).length >= 40 ? text : [text, imageCaptions[0]].filter(Boolean).join('｜');
					const firstSentence = titleContext.split(/[。！？.!?]/u)[0]?.trim();
					const titleSource = firstSentence || (tags.length > 0 ? `摄影作品：${tags.map(tag => `#${tag}`).join(' ')}` : text);
					const titleCharacters = Array.from(titleSource);
					const title = `${titleCharacters.slice(0, 64).join('')}${titleCharacters.length > 64 ? '…' : ''}`;
					const excerpt = searchCharacters.length > titleCharacters.length + 20
						? `${searchCharacters.slice(0, 180).join('')}${searchCharacters.length > 180 ? '…' : ''}`
						: undefined;
					const authorName = author.name?.trim() || `@${author.username}`;
					const authorUrl = `${this.config.url}/@${encodeURIComponent(author.username)}`;

					rankedNotes.push({
						score: Math.min(searchCharacters.length, 300) + Math.min(tags.length, 4) * 40,
						note: {
							url: `${this.config.url}/notes/${note.id}`,
							title,
							...(excerpt ? { excerpt } : {}),
							authorUrl,
							authorName,
							publishedAt: publishedDate.toISOString(),
							tags,
						},
					});
				}

				featuredNotes = rankedNotes
					.sort((a, b) => b.score - a.score || b.note.publishedAt.localeCompare(a.note.publishedAt))
					.slice(0, 6)
					.map(entry => entry.note);
			}
		}

		const cacheEntry = { notes: featuredNotes, at: Date.now() };
		if (normalizedTag == null) {
			this.homepageSeoNotesCache = cacheEntry;
		} else {
			if (this.tagSeoNotesCache.size >= 128 && !this.tagSeoNotesCache.has(normalizedTag)) {
				const oldestTag = [...this.tagSeoNotesCache.entries()].sort((a, b) => a[1].at - b[1].at)[0]?.[0];
				if (oldestTag != null) this.tagSeoNotesCache.delete(oldestTag);
			}
			this.tagSeoNotesCache.set(normalizedTag, cacheEntry);
		}
		return featuredNotes;
	}

	@bindThis
	private async getGallerySeoNotes(): Promise<SeoRecentNote[]> {
		const cacheTtl = ms('30 seconds');
		if (this.gallerySeoNotesCache != null && Date.now() - this.gallerySeoNotesCache.at < cacheTtl) {
			return this.gallerySeoNotesCache.notes;
		}

		const featuredNotes: SeoRecentNote[] = [];
		if (this.meta.ugcVisibilityForVisitor !== 'none') {
			const candidates = await this.galleryPostsRepository.find({
				where: { isSensitive: false },
				order: { updatedAt: 'DESC' },
				take: 100,
				relations: { user: true },
			});

			const candidateUserIds = [...new Set(candidates
				.filter(post => post.user != null && post.user.host == null && !post.user.isDeleted && !post.user.isSuspended && !post.user.requireSigninToViewContents)
				.map(post => post.userId))];
			const profiles = candidateUserIds.length > 0
				? await this.userProfilesRepository.find({
					where: { userId: In(candidateUserIds), noCrawle: false, preventAiLearning: false },
					select: { userId: true },
				})
				: [];
			const indexableUserIds = new Set(profiles.map(profile => profile.userId));
			const candidateFileIds = [...new Set(candidates.flatMap(post => post.fileIds))];
			const imageFiles = candidateFileIds.length > 0
				? await this.driveFilesRepository.find({
					where: { id: In(candidateFileIds), isSensitive: false },
					select: { id: true, type: true },
				})
				: [];
			const visibleImageFileIds = new Set(imageFiles
				.filter(file => file.type.startsWith('image/'))
				.map(file => file.id));

			for (const post of candidates) {
				const author = post.user;
				const title = post.title.trim();
				const description = post.description?.replace(/\s+/g, ' ').trim() ?? '';
				const hasImage = post.fileIds.some(fileId => visibleImageFileIds.has(fileId));
				if (
					author == null ||
					author.host != null ||
					author.isDeleted ||
					author.isSuspended ||
					author.requireSigninToViewContents ||
					!indexableUserIds.has(post.userId) ||
					title.length < 3 ||
					(!hasImage && Array.from(description).length < 40)
				) continue;

				const publishedDate = this.idService.parse(post.id).date;
				const authorName = author.name?.trim() || `@${author.username}`;
				const descriptionCharacters = Array.from(description);
				const excerpt = descriptionCharacters.length > 180
					? `${descriptionCharacters.slice(0, 179).join('')}…`
					: description || undefined;
				featuredNotes.push({
					url: `${this.config.url}/gallery/${post.id}`,
					title,
					...(excerpt ? { excerpt } : {}),
					authorUrl: `${this.config.url}/@${encodeURIComponent(author.username)}`,
					authorName,
					publishedAt: publishedDate.toISOString(),
					tags: (post.tags ?? []).filter(tag => tag.trim() !== '').slice(0, 4),
				});
				if (featuredNotes.length >= 6) break;
			}
		}

		this.gallerySeoNotesCache = { notes: featuredNotes, at: Date.now() };
		return featuredNotes;
	}

	@bindThis
	private async getUserSeoNotes(user: MiUser): Promise<SeoRecentNote[]> {
		const candidates = await this.notesRepository.find({
			where: {
				userId: user.id,
				visibility: 'public',
				userHost: IsNull(),
				channelId: IsNull(),
				id: MoreThan(this.idService.gen(Date.now() - ms('90 days'))),
				replyId: IsNull(),
				renoteId: IsNull(),
				cw: IsNull(),
				hasPoll: false,
			},
			order: { id: 'DESC' },
			take: 60,
			select: { id: true, text: true, tags: true, fileIds: true },
		});
		const imageCaptionsByNoteId = await this.getSeoNoteImageCaptions(candidates);

		const authorName = user.name?.trim() || `@${user.username}`;
		const authorUrl = `${this.config.url}/@${encodeURIComponent(user.username)}`;
		const seoNotes: SeoRecentNote[] = [];

		for (const note of candidates) {
			const publishedDate = this.idService.parse(note.id).date;
			if (
				shouldHideNoteByTime(user.makeNotesHiddenBefore, publishedDate) ||
				shouldHideNoteByTime(user.makeNotesFollowersOnlyBefore, publishedDate)
			) continue;

			const text = note.text?.replace(/\s+/g, ' ').trim() ?? '';
			const imageCaptions = imageCaptionsByNoteId.get(note.id) ?? [];
			const searchText = this.getSeoNoteSearchText(text, imageCaptions);
			const searchCharacters = Array.from(searchText);
			const tags = (note.tags ?? []).filter(tag => tag.trim() !== '').slice(0, 4);
			if (searchCharacters.length < 40) continue;

			const titleContext = Array.from(text).length >= 40 ? text : [text, imageCaptions[0]].filter(Boolean).join('｜');
			const firstSentence = titleContext.split(/[。！？.!?]/u)[0]?.trim();
			const titleSource = firstSentence || (tags.length > 0 ? `摄影作品：${tags.map(tag => `#${tag}`).join(' ')}` : `摄影作品 ${publishedDate.toISOString().slice(0, 10)}`);
			const titleCharacters = Array.from(titleSource);
			const title = `${titleCharacters.slice(0, 64).join('')}${titleCharacters.length > 64 ? '…' : ''}`;
			const excerpt = searchCharacters.length > titleCharacters.length + 20
				? `${searchCharacters.slice(0, 180).join('')}${searchCharacters.length > 180 ? '…' : ''}`
				: undefined;

			seoNotes.push({
				url: `${this.config.url}/notes/${note.id}`,
				title,
				...(excerpt ? { excerpt } : {}),
				authorUrl,
				authorName,
				publishedAt: publishedDate.toISOString(),
				tags,
			});
			if (seoNotes.length >= 6) break;
		}

		return seoNotes;
	}

	@bindThis
	private async manifestHandler(reply: FastifyReply) {
		let manifest = {
			// 空文字列の場合右辺を使いたいため
			// eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
			'short_name': this.meta.shortName || this.meta.name || this.config.host,
			// 空文字列の場合右辺を使いたいため
			// eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
			'name': this.meta.name || this.config.host,
			'start_url': '/',
			'display': 'standalone',
			'background_color': '#313a42',
			// 空文字列の場合右辺を使いたいため
			// eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
			'theme_color': this.meta.themeColor || '#86b300',
			'icons': [{
				// 空文字列の場合右辺を使いたいため
				// eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
				'src': this.meta.app192IconUrl || '/static-assets/icons/192.png',
				'sizes': '192x192',
				'type': 'image/png',
				'purpose': 'maskable',
			}, {
				// 空文字列の場合右辺を使いたいため
				// eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
				'src': this.meta.app512IconUrl || '/static-assets/icons/512.png',
				'sizes': '512x512',
				'type': 'image/png',
				'purpose': 'maskable',
			}, {
				'src': '/static-assets/splash.png',
				'sizes': '300x300',
				'type': 'image/png',
				'purpose': 'any',
			}],
			'share_target': {
				'action': '/share/',
				'method': 'GET',
				'enctype': 'application/x-www-form-urlencoded',
				'params': {
					'title': 'title',
					'text': 'text',
					'url': 'url',
				},
			},
			'shortcuts': [{
				'name': 'Safemode',
				'url': '/?safemode=true',
			}],
		};

		manifest = {
			...manifest,
			...JSON.parse(this.meta.manifestJsonOverride === '' ? '{}' : this.meta.manifestJsonOverride),
		};

		reply.header('Cache-Control', 'max-age=300');
		return (manifest);
	}

	@bindThis
	public createServer(fastify: FastifyInstance, options: FastifyPluginOptions, done: (err?: Error) => void) {
		const configUrl = new URL(this.config.url);

		fastify.addHook('onRequest', (request, reply, done) => {
			// クリックジャッキング防止のためiFrameの中に入れられないようにする
			reply.header('X-Frame-Options', 'DENY');
			done();
		});

		//#region vite assets
		if (this.config.frontendEmbedManifestExists) {
			this.clientLoggerService.logger.info(`[ClientServerService] Using built frontend vite assets. ${this.frontendViteOut}`);
			fastify.register((fastify, options, done) => {
				fastify.register(fastifyStatic, {
					root: this.frontendViteOut,
					prefix: '/vite/',
					maxAge: ms('30 days'),
					immutable: true,
					decorateReply: false,
				});
				fastify.register(fastifyStatic, {
					root: this.frontendEmbedViteOut,
					prefix: '/embed_vite/',
					maxAge: ms('30 days'),
					immutable: true,
					decorateReply: false,
				});
				fastify.addHook('onRequest', handleRequestRedirectToOmitSearch);
				done();
			});
		} else {
			this.clientLoggerService.logger.info('[ClientServerService] Proxying to Vite dev server.');
			const fastifyProxy = import('@fastify/http-proxy');

			const urlOriginWithoutPort = configUrl.origin.replace(/:\d+$/, '');

			const port = (process.env.VITE_PORT ?? '5173');
			fastify.register(fastifyProxy, {
				upstream: urlOriginWithoutPort + ':' + port,
				prefix: '/vite',
				rewritePrefix: '/vite',
			});

			const embedPort = (process.env.EMBED_VITE_PORT ?? '5174');
			fastify.register(fastifyProxy, {
				upstream: urlOriginWithoutPort + ':' + embedPort,
				prefix: '/embed_vite',
				rewritePrefix: '/embed_vite',
			});
		}
		//#endregion

		//#region static assets

		fastify.register(fastifyStatic, {
			root: this.staticAssets,
			prefix: '/static-assets/',
			maxAge: ms('7 days'),
			decorateReply: false,
		});

		fastify.register(fastifyStatic, {
			root: this.clientAssets,
			prefix: '/client-assets/',
			maxAge: ms('7 days'),
			decorateReply: false,
		});

		fastify.register(fastifyStatic, {
			root: this.assets,
			prefix: '/assets/',
			maxAge: ms('7 days'),
			decorateReply: false,
		});

		fastify.register((fastify, options, done) => {
			fastify.register(fastifyStatic, {
				root: this.tarball,
				prefix: '/tarball/',
				maxAge: ms('30 days'),
				immutable: true,
				decorateReply: false,
			});
			fastify.addHook('onRequest', handleRequestRedirectToOmitSearch);
			done();
		});

		fastify.get('/favicon.ico', async (request, reply) => {
			return reply.sendFile('/favicon.ico', this.staticAssets);
		});

		fastify.get('/apple-touch-icon.png', async (request, reply) => {
			return reply.sendFile('/apple-touch-icon.png', this.staticAssets);
		});

		fastify.get<{ Params: { path: string } }>('/fluent-emoji/:path(.*)', async (request, reply) => {
			const path = request.params.path;

			if (!path.match(/^[0-9a-f-]+\.png$/)) {
				reply.code(404);
				return;
			}

			reply.header('Content-Security-Policy', 'default-src \'none\'; style-src \'unsafe-inline\'');

			return reply.sendFile(path, this.fluentEmojiDir, {
				maxAge: ms('30 days'),
			});
		});

		fastify.get<{ Params: { path: string } }>('/twemoji/:path(.*)', async (request, reply) => {
			const path = request.params.path;

			if (!path.match(/^[0-9a-f-]+\.svg$/)) {
				reply.code(404);
				return;
			}

			reply.header('Content-Security-Policy', 'default-src \'none\'; style-src \'unsafe-inline\'');

			return reply.sendFile(path, this.twemojiDir, {
				maxAge: ms('30 days'),
			});
		});

		fastify.get<{ Params: { path: string } }>('/twemoji-badge/:path(.*)', async (request, reply) => {
			const path = request.params.path;

			if (!path.match(/^[0-9a-f-]+\.png$/)) {
				reply.code(404);
				return;
			}

			const mask = await sharp(
				`${this.twemojiDir}/${path.replace('.png', '')}.svg`,
				{ density: 1000 },
			)
				.resize(488, 488)
				.greyscale()
				.normalise()
				.linear(1.75, -(128 * 1.75) + 128) // 1.75x contrast
				.flatten({ background: '#000' })
				.extend({
					top: 12,
					bottom: 12,
					left: 12,
					right: 12,
					background: '#000',
				})
				.toColorspace('b-w')
				.png()
				.toBuffer();

			const buffer = await sharp({
				create: { width: 512, height: 512, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
			})
				.pipelineColorspace('b-w')
				.boolean(mask, 'eor')
				.resize(96, 96)
				.png()
				.toBuffer();

			reply.header('Content-Security-Policy', 'default-src \'none\'; style-src \'unsafe-inline\'');
			reply.header('Cache-Control', 'max-age=2592000');
			reply.header('Content-Type', 'image/png');
			return buffer;
		});

		// ServiceWorker
		fastify.get('/sw.js', async (request, reply) => {
			return await reply.sendFile('/sw.js', this.swAssets, {
				maxAge: ms('10 minutes'),
			});
		});

		// Manifest
		fastify.get('/manifest.json', async (request, reply) => await this.manifestHandler(reply));

		// Android App Links verification for the CaptRAW client
		// (com.captraw.captraw_android). SHA-256 fingerprint of the app signing key.
		fastify.get('/.well-known/assetlinks.json', async (request, reply) => {
			reply.header('Cache-Control', 'public, max-age=3600');
			reply.type('application/json');
			return reply.send(JSON.stringify([{
				relation: ['delegate_permission/common.handle_all_urls'],
				target: {
					namespace: 'android_app',
					package_name: 'com.captraw.captraw_android',
					sha256_cert_fingerprints: [
						'36:18:D9:C0:FB:A8:3A:C8:52:ED:90:D0:46:BA:24:A3:C3:47:1F:98:7A:23:D6:8A:39:CD:81:42:E3:92:CA:A9',
					],
				},
			}]));
		});

		// Embed Javascript
		fastify.get('/embed.js', async (request, reply) => {
			return await reply.sendFile('/embed.js', this.staticAssets, {
				maxAge: ms('1 day'),
			});
		});

		fastify.get('/robots.txt', async (request, reply) => {
			const disallowedPaths = [
				'/settings',
				'/admin',
				'/custom-emojis-manager',
				'/avatar-decorations',
				'/chat',
				'/share',
				'/my',
				'/lookup',
				'/api-console',
				'/install-extensions',
				'/api',
				'/api-doc',
				'/api.json',
				'/signup',
				'/signup-pending',
				'/signin-flow',
				'/signin-with-passkey',
				'/clear-browser-cache',
				'/inbox',
				'/streaming',
				'/miauth',
				'/oauth',
				'/proxy',
				'/url',
				'/flush',
				'/cli',
				'/_info_card_',
			];

			if (this.meta.ugcVisibilityForVisitor === 'none') {
				disallowedPaths.push(
					'/@',
					'/notes',
					'/tags',
				);
			}

			let content = `User-agent: *\n`;
			content += disallowedPaths.map((path) => `Disallow: ${path}`).join('\n') + '\n';
			content += 'Allow: /\n';
			content += `Sitemap: ${this.config.url}/sitemap.xml\n`;

			reply.header('Content-Type', 'text/plain; charset=utf-8');
			return await reply.send(content);
		});

		// Sitemap
		fastify.get('/sitemap.xml', async (request, reply) => {
			const ttl = ms('1 hour');
			if (this.sitemapCache != null && Date.now() - this.sitemapCache.at < ttl) {
				reply.header('Content-Type', 'application/xml; charset=utf-8');
				reply.header('Cache-Control', 'public, max-age=3600');
				return await reply.send(this.sitemapCache.body);
			}

			const origin = this.config.url;
			const urls: string[] = [];

			const staticPaths = ['/', '/about'];
			for (const path of staticPaths) {
				urls.push(`<url><loc>${escapeValue(origin + path)}</loc></url>`);
			}

			if (this.meta.ugcVisibilityForVisitor !== 'none') {
				const gallerySeoNotes = await this.getGallerySeoNotes();
				if (gallerySeoNotes.length >= 3 && new Set(gallerySeoNotes.map(note => note.authorUrl)).size >= 2) {
					urls.push(`<url><loc>${escapeValue(origin + '/gallery')}</loc></url>`);
				}

				const users = await this.usersRepository.find({
					where: {
						host: IsNull(),
						isDeleted: false,
						isSuspended: false,
						requireSigninToViewContents: false,
						notesCount: MoreThan(0),
					},
					order: { lastActiveDate: 'DESC' },
					take: 5000,
					select: {
						id: true,
						username: true,
						makeNotesHiddenBefore: true,
						makeNotesFollowersOnlyBefore: true,
					},
				});

				const profiles = await this.userProfilesRepository.find({
					where: { userId: In(users.map(u => u.id)), noCrawle: false },
					select: { userId: true, description: true, preventAiLearning: true },
				});
				const crawableUserIds = new Set(profiles.map(p => p.userId));
				const tagIndexableUserIds = new Set(profiles.filter(profile => !profile.preventAiLearning).map(profile => profile.userId));
				const preventAiLearningUserIds = new Set(profiles.filter(profile => profile.preventAiLearning).map(profile => profile.userId));
				const profileDescriptionsByUserId = new Map(profiles.map(profile => [profile.userId, profile.description]));
				const sitemapProfileUserIds = new Set<string>();
				const indexableUsersById = new Map<string, typeof users[number]>();
				for (const user of users) {
					if (!crawableUserIds.has(user.id)) continue;
					indexableUsersById.set(user.id, user);
					if (Array.from(profileDescriptionsByUserId.get(user.id)?.replace(/\s+/g, ' ').trim() ?? '').length >= 20) {
						sitemapProfileUserIds.add(user.id);
					}
				}

				const notes = await this.notesRepository.find({
					where: {
						visibility: 'public',
						userHost: IsNull(),
						channelId: IsNull(),
						replyId: IsNull(),
						renoteId: IsNull(),
						cw: IsNull(),
					},
					order: { id: 'DESC' },
					take: 10000,
					select: { id: true, userId: true, text: true, tags: true, attachedFileTypes: true, fileIds: true, hasPoll: true },
				});

				const pages = await this.pagesRepository.find({
					where: { visibility: 'public' },
					order: { updatedAt: 'DESC' },
					take: 10000,
					select: { name: true, title: true, summary: true, content: true, userId: true, updatedAt: true },
				});

				const galleryPosts = await this.galleryPostsRepository.find({
					where: { isSensitive: false },
					order: { updatedAt: 'DESC' },
					take: 10000,
					select: { id: true, userId: true, updatedAt: true, title: true, description: true, fileIds: true },
				});
				const candidateAuthorIds = [...new Set([
					...notes.map(note => note.userId),
					...pages.map(page => page.userId),
					...galleryPosts.map(post => post.userId),
				])].filter(id => !crawableUserIds.has(id));
				if (candidateAuthorIds.length > 0) {
					const candidateUsers = await this.usersRepository.find({
						where: {
							id: In(candidateAuthorIds),
							host: IsNull(),
							isDeleted: false,
							isSuspended: false,
							requireSigninToViewContents: false,
						},
						select: {
							id: true,
							username: true,
							makeNotesHiddenBefore: true,
							makeNotesFollowersOnlyBefore: true,
						},
					});
					const candidateUserIds = candidateUsers.map(user => user.id);
					const candidateProfiles = candidateUserIds.length > 0
						? await this.userProfilesRepository.find({
							where: { userId: In(candidateUserIds), noCrawle: false },
							select: { userId: true, description: true, preventAiLearning: true },
						})
						: [];
					const candidateCrawableUserIds = new Set(candidateProfiles.map(profile => profile.userId));
					for (const profile of candidateProfiles) {
						profileDescriptionsByUserId.set(profile.userId, profile.description);
						if (profile.preventAiLearning) preventAiLearningUserIds.add(profile.userId);
						if (!profile.preventAiLearning) tagIndexableUserIds.add(profile.userId);
					}
					for (const user of candidateUsers) {
						if (!candidateCrawableUserIds.has(user.id)) continue;
						crawableUserIds.add(user.id);
						indexableUsersById.set(user.id, user);
						if (Array.from(profileDescriptionsByUserId.get(user.id)?.replace(/\s+/g, ' ').trim() ?? '').length >= 20) {
							sitemapProfileUserIds.add(user.id);
						}
					}
				}

				const galleryPostsNeedingImageLookup = galleryPosts.filter(post =>
					crawableUserIds.has(post.userId) &&
					Array.from(post.title.trim()).length >= 3 &&
					Array.from(post.description?.trim() ?? '').length < 40,
				);
				const galleryFileIds = [...new Set(galleryPostsNeedingImageLookup.flatMap(post => post.fileIds))];
				const galleryImageFileIds = new Set<string>();
				for (let offset = 0; offset < galleryFileIds.length; offset += 5000) {
					const files = await this.driveFilesRepository.find({
						where: { id: In(galleryFileIds.slice(offset, offset + 5000)), isSensitive: false },
						select: { id: true, type: true },
					});
					for (const file of files) {
						if (file.type.startsWith('image/')) galleryImageFileIds.add(file.id);
					}
				}

				const imageCaptionsByNoteId = await this.getSeoNoteImageCaptions(notes.filter(note => crawableUserIds.has(note.userId)));
				const tagNoteStats = new Map<string, { noteCount: number; userIds: Set<string> }>();
				const profileSeoNotesAfterId = this.idService.gen(Date.now() - ms('90 days'));
				const profileSeoNoteCandidateCounts = new Map<string, number>();
				for (const note of notes) {
					if (!crawableUserIds.has(note.userId)) continue;
					let profileSeoNoteRank = 0;
					if (note.id > profileSeoNotesAfterId && !note.hasPoll) {
						profileSeoNoteRank = (profileSeoNoteCandidateCounts.get(note.userId) ?? 0) + 1;
						profileSeoNoteCandidateCounts.set(note.userId, profileSeoNoteRank);
					}
					const noteSearchText = this.getSeoNoteSearchText(note.text, imageCaptionsByNoteId.get(note.id));
					const noteTextLength = Array.from(noteSearchText).length;
					if (noteTextLength < 40) continue;
					const author = indexableUsersById.get(note.userId);
					if (author == null) continue;
					const createdAt = this.idService.parse(note.id).date;
					if (
						shouldHideNoteByTime(author.makeNotesHiddenBefore, createdAt) ||
						shouldHideNoteByTime(author.makeNotesFollowersOnlyBefore, createdAt)
					) continue;
					if (
						profileSeoNoteRank > 0 &&
						profileSeoNoteRank <= 60 &&
						!preventAiLearningUserIds.has(note.userId)
					) sitemapProfileUserIds.add(note.userId);
					urls.push(`<url><loc>${escapeValue(origin + '/notes/' + note.id)}</loc><lastmod>${escapeValue(this.idService.parse(note.id).date.toISOString())}</lastmod></url>`);

					if (
						note.id > profileSeoNotesAfterId &&
						!note.hasPoll &&
						noteTextLength >= 40 &&
						tagIndexableUserIds.has(note.userId)
					) {
						const noteTags = new Set((note.tags ?? []).map(normalizeTag).filter(tag => tag !== ''));
						for (const tag of noteTags) {
							const stats = tagNoteStats.get(tag) ?? { noteCount: 0, userIds: new Set<string>() };
							stats.noteCount++;
							stats.userIds.add(note.userId);
							tagNoteStats.set(tag, stats);
						}
					}
				}

				const indexableTags = [...tagNoteStats.entries()]
					.filter(([, stats]) => stats.noteCount >= 3 && stats.userIds.size >= 2)
					.sort((a, b) => b[1].noteCount - a[1].noteCount || a[0].localeCompare(b[0]))
					.slice(0, 200);
				for (const [tag] of indexableTags) {
					urls.push(`<url><loc>${escapeValue(`${origin}/tags/${encodeURIComponent(tag)}`)}</loc></url>`);
				}

				for (const page of pages) {
					if (!crawableUserIds.has(page.userId)) continue;
					const author = indexableUsersById.get(page.userId);
					if (author == null) continue;
					const pageTitle = page.title.trim() || page.name;
					const pageText = [page.summary?.replace(/\s+/g, ' ').trim(), getPageSeoText(page.content).replace(/\s+/g, ' ').trim()]
						.filter(text => text != null && text !== '')
						.join(' ');
					if (Array.from(pageTitle).length < 3 || Array.from(pageText).length < 40) continue;
					const pageUrl = `${origin}/@${encodeURIComponent(author.username)}/pages/${encodeURIComponent(page.name)}`;
					urls.push(`<url><loc>${escapeValue(pageUrl)}</loc><lastmod>${escapeValue(page.updatedAt.toISOString())}</lastmod></url>`);
				}

				for (const post of galleryPosts) {
					if (!crawableUserIds.has(post.userId)) continue;
					const author = indexableUsersById.get(post.userId);
					if (author == null) continue;
					const titleLength = Array.from(post.title.trim()).length;
					const descriptionLength = Array.from(post.description?.trim() ?? '').length;
					const hasVisibleImage = post.fileIds.some(fileId => galleryImageFileIds.has(fileId));
					if (titleLength < 3 || (!hasVisibleImage && descriptionLength < 40)) continue;
					urls.push(`<url><loc>${escapeValue(origin + '/gallery/' + post.id)}</loc><lastmod>${escapeValue(post.updatedAt.toISOString())}</lastmod></url>`);
				}

				for (const userId of sitemapProfileUserIds) {
					const user = indexableUsersById.get(userId);
					if (user == null) continue;
					urls.push(`<url><loc>${escapeValue(origin + '/@' + encodeURIComponent(user.username))}</loc></url>`);
				}
			}

			const body = '<?xml version="1.0" encoding="UTF-8"?>\n'
				+ '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
				+ urls.join('\n')
				+ '\n</urlset>\n';

			this.sitemapCache = { body, at: Date.now() };

			reply.header('Content-Type', 'application/xml; charset=utf-8');
			reply.header('Cache-Control', 'public, max-age=3600');
			return await reply.send(body);
		});

		// OpenSearch XML
		fastify.get('/opensearch.xml', async (request, reply) => {
			const name = this.meta.name ?? 'Misskey';
			let content = '';
			content += '<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/" xmlns:moz="http://www.mozilla.org/2006/browser/search/">';
			content += `<ShortName>${name}</ShortName>`;
			content += `<Description>${name} Search</Description>`;
			content += '<InputEncoding>UTF-8</InputEncoding>';
			content += `<Image width="16" height="16" type="image/x-icon">${this.config.url}/favicon.ico</Image>`;
			content += `<Url type="text/html" template="${this.config.url}/search?q={searchTerms}"/>`;
			content += '</OpenSearchDescription>';

			reply.header('Content-Type', 'application/opensearchdescription+xml');
			return await reply.send(content);
		});

		//#endregion

		const renderBase = async (reply: FastifyReply, data: Partial<Parameters<typeof BasePage>[0]> = {}) => {
			reply.header('Cache-Control', 'public, max-age=30');
			return await HtmlTemplateService.replyHtml(reply, BasePage({
				img: this.meta.bannerUrl ?? undefined,
				title: this.meta.name ?? 'Misskey',
				desc: this.meta.description == null ? undefined : htmlToPlainText(this.meta.description),
				...(await this.htmlTemplateService.getCommonData()),
				...data,
			}));
		};

		// URL preview endpoint
		fastify.get<{ Querystring: { url: string; lang: string; } }>('/url', (request, reply) => this.urlPreviewService.handle(request, reply));

		const getFeed = async (acct: string) => {
			const { username, host } = Acct.parse(acct);
			const user = await this.usersRepository.findOneBy({
				usernameLower: username.toLowerCase(),
				host: host ?? IsNull(),
				isSuspended: false,
				requireSigninToViewContents: false,
			});

			if (user == null) return null;

			if (this.meta.ugcVisibilityForVisitor === 'none' || (this.meta.ugcVisibilityForVisitor === 'local' && user.host != null)) {
				return null;
			}

			return await this.feedService.packFeed(user);
		};

		// Atom
		fastify.get<{ Params: { user?: string; } }>('/@:user.atom', async (request, reply) => {
			if (request.params.user == null) return await renderBase(reply);

			const feed = await getFeed(request.params.user);

			if (feed) {
				reply.header('Content-Type', 'application/atom+xml; charset=utf-8');
				return feed.atom1();
			} else {
				reply.code(404);
				return;
			}
		});

		// RSS
		fastify.get<{ Params: { user?: string; } }>('/@:user.rss', async (request, reply) => {
			if (request.params.user == null) return await renderBase(reply);

			const feed = await getFeed(request.params.user);

			if (feed) {
				reply.header('Content-Type', 'application/rss+xml; charset=utf-8');
				return feed.rss2();
			} else {
				reply.code(404);
				return;
			}
		});

		// JSON
		fastify.get<{ Params: { user?: string; } }>('/@:user.json', async (request, reply) => {
			if (request.params.user == null) return await renderBase(reply);

			const feed = await getFeed(request.params.user);

			if (feed) {
				reply.header('Content-Type', 'application/json; charset=utf-8');
				return feed.json1();
			} else {
				reply.code(404);
				return;
			}
		});

		//#region SSR
		// User
		fastify.get<{ Params: { user: string; sub?: string; } }>('/@:user/:sub?', async (request, reply) => {
			const { username, host } = Acct.parse(request.params.user);
			const user = await this.usersRepository.findOneBy({
				usernameLower: username.toLowerCase(),
				host: host ?? IsNull(),
				isDeleted: false,
				isSuspended: false,
			});

			vary(reply.raw, 'Accept');

			if (
				user != null && (
					this.meta.ugcVisibilityForVisitor === 'all' ||
						(this.meta.ugcVisibilityForVisitor === 'local' && user.host == null)
				)
			) {
				const profile = await this.userProfilesRepository.findOneByOrFail({ userId: user.id });
				const seoNotes = user.host == null &&
					!profile.noCrawle &&
					!profile.preventAiLearning &&
					!user.requireSigninToViewContents &&
					request.params.sub == null
					? await this.getUserSeoNotes(user)
					: [];

				reply.header('Cache-Control', 'public, max-age=15');
				if (profile.preventAiLearning) {
					reply.header('X-Robots-Tag', 'noimageai, noai');
				}

				const _user = await this.userEntityService.pack(user, null, {
					schema: 'UserDetailed',
					userProfile: profile,
				});

				return await HtmlTemplateService.replyHtml(reply, UserPage({
					user: _user,
					profile,
					seoNotes,
					sub: request.params.sub,
					...(await this.htmlTemplateService.getCommonData()),
					clientCtxJson: htmlSafeJsonStringify({
						user: _user,
					}),
				}));
			} else {
				// リモートユーザーなので
				// モデレータがAPI経由で参照可能にするために404にはしない
				return await renderBase(reply, { noindex: true });
			}
		});

		fastify.get<{ Params: { user: string; } }>('/users/:user', async (request, reply) => {
			const user = await this.usersRepository.findOneBy({
				id: request.params.user,
				host: IsNull(),
				isSuspended: false,
			});

			if (user == null) {
				reply.code(404);
				return;
			}

			vary(reply.raw, 'Accept');

			reply.redirect(`/@${user.username}${ user.host == null ? '' : '@' + user.host}`);
		});

		// Note
		fastify.get<{ Params: { note: string; } }>('/notes/:note', async (request, reply) => {
			vary(reply.raw, 'Accept');

			const note = await this.notesRepository.findOne({
				where: {
					id: request.params.note,
					visibility: In(['public', 'home']),
				},
				relations: {
					user: true,
					reply: true,
					renote: true,
				},
			});

			if (
				note &&
				note.user != null &&
				!note.user.isDeleted &&
				!note.user.isSuspended &&
				!note.user.requireSigninToViewContents &&
				(this.meta.ugcVisibilityForVisitor === 'all' ||
					(this.meta.ugcVisibilityForVisitor === 'local' && note.userHost == null)
				)
			) {
				const _note = await this.noteEntityService.pack(note);
				const profile = await this.userProfilesRepository.findOneByOrFail({ userId: note.userId });
				reply.header('Cache-Control', 'public, max-age=15');
				if (profile.preventAiLearning) {
					reply.header('X-Robots-Tag', 'noimageai, noai');
				}
				return await HtmlTemplateService.replyHtml(reply, NotePage({
					note: _note,
					profile,
					...(await this.htmlTemplateService.getCommonData()),
					clientCtxJson: htmlSafeJsonStringify({
						note: _note,
					}),
				}));
			} else {
				return await renderBase(reply, { noindex: true });
			}
		});

		// Page
		fastify.get<{ Params: { user: string; page: string; } }>('/@:user/pages/:page', async (request, reply) => {
			const { username, host } = Acct.parse(request.params.user);
			const user = await this.usersRepository.findOneBy({
				usernameLower: username.toLowerCase(),
				host: host ?? IsNull(),
				isDeleted: false,
				isSuspended: false,
			});

			if (user == null) return await renderBase(reply, { noindex: true });

			const page = await this.pagesRepository.findOneBy({
				name: request.params.page,
				userId: user.id,
			});

			if (page && page.visibility === 'public' && this.meta.ugcVisibilityForVisitor !== 'none' && (this.meta.ugcVisibilityForVisitor === 'all' || user.host == null)) {
				const _page = await this.pageEntityService.pack(page);
				const profile = await this.userProfilesRepository.findOneByOrFail({ userId: page.userId });
				const indexable = isPageSeoIndexable(_page, profile);
				reply.header('Cache-Control', 'public, max-age=15');
				if (profile.preventAiLearning) {
					reply.header('X-Robots-Tag', 'noimageai, noai');
				}
				return await HtmlTemplateService.replyHtml(reply, PagePage({
					page: _page,
					profile,
					clientCtxJson: indexable ? htmlSafeJsonStringify({ page: _page }) : undefined,
					...(await this.htmlTemplateService.getCommonData()),
				}));
			} else {
				return await renderBase(reply, { noindex: true });
			}
		});

		// Flash
		fastify.get<{ Params: { id: string; } }>('/play/:id', async (request, reply) => {
			const flash = await this.flashsRepository.findOneBy({
				id: request.params.id,
			});

			if (flash) {
				const _flash = await this.flashEntityService.pack(flash);
				const profile = await this.userProfilesRepository.findOneByOrFail({ userId: flash.userId });
				reply.header('Cache-Control', 'public, max-age=15');
				if (profile.preventAiLearning) {
					reply.header('X-Robots-Tag', 'noimageai, noai');
				}
				return await HtmlTemplateService.replyHtml(reply, FlashPage({
					flash: _flash,
					profile,
					...(await this.htmlTemplateService.getCommonData()),
				}));
			} else {
				return await renderBase(reply);
			}
		});

		// Clip
		fastify.get<{ Params: { clip: string; } }>('/clips/:clip', async (request, reply) => {
			const clip = await this.clipsRepository.findOneBy({
				id: request.params.clip,
			});

			if (clip && clip.isPublic) {
				const _clip = await this.clipEntityService.pack(clip);
				const profile = await this.userProfilesRepository.findOneByOrFail({ userId: clip.userId });
				reply.header('Cache-Control', 'public, max-age=15');
				if (profile.preventAiLearning) {
					reply.header('X-Robots-Tag', 'noimageai, noai');
				}
				return await HtmlTemplateService.replyHtml(reply, ClipPage({
					clip: _clip,
					profile,
					...(await this.htmlTemplateService.getCommonData()),
					clientCtxJson: htmlSafeJsonStringify({
						clip: _clip,
					}),
				}));
			} else {
				return await renderBase(reply);
			}
		});

		// Gallery post
		fastify.get<{ Params: { post: string; } }>('/gallery/:post', async (request, reply) => {
			const post = await this.galleryPostsRepository.findOne({
				where: { id: request.params.post },
				relations: { user: true },
			});

			if (post?.user != null) {
				const _post = await this.galleryPostEntityService.pack(post);
				const profile = await this.userProfilesRepository.findOneByOrFail({ userId: post.userId });
				const hasVisibleImage = (_post.files ?? []).some(file => file.type.startsWith('image/') && !file.isSensitive);
				const descriptionLength = Array.from(post.description?.trim() ?? '').length;
				const hasIndexableContent = Array.from(post.title.trim()).length >= 3 && (hasVisibleImage || descriptionLength >= 40);
				const indexable = this.meta.ugcVisibilityForVisitor !== 'none' &&
					(this.meta.ugcVisibilityForVisitor === 'all' || post.user.host == null) &&
					!post.user.isDeleted &&
					!post.user.isSuspended &&
					!post.user.requireSigninToViewContents &&
					!post.isSensitive &&
					!profile.noCrawle &&
					hasIndexableContent;
				reply.header('Cache-Control', 'public, max-age=15');
				const robotsTags = [
					...(!indexable ? ['noindex', 'follow'] : []),
					...(profile.preventAiLearning ? ['noimageai', 'noai'] : []),
				];
				if (robotsTags.length > 0) reply.header('X-Robots-Tag', robotsTags.join(', '));
				return await HtmlTemplateService.replyHtml(reply, GalleryPostPage({
					galleryPost: _post,
					profile,
					indexable,
					clientCtxJson: indexable ? htmlSafeJsonStringify({ galleryPost: _post }) : undefined,
					...(await this.htmlTemplateService.getCommonData()),
				}));
			} else {
				return await renderBase(reply, { noindex: true });
			}
		});

		// Channel
		fastify.get<{ Params: { channel: string; } }>('/channels/:channel', async (request, reply) => {
			const channel = await this.channelsRepository.findOneBy({
				id: request.params.channel,
			});

			if (channel) {
				const _channel = await this.channelEntityService.pack(channel);
				reply.header('Cache-Control', 'public, max-age=15');
				return await HtmlTemplateService.replyHtml(reply, ChannelPage({
					channel: _channel,
					...(await this.htmlTemplateService.getCommonData()),
				}));
			} else {
				return await renderBase(reply);
			}
		});

		// Reversi game
		fastify.get<{ Params: { game: string; } }>('/reversi/g/:game', async (request, reply) => {
			const game = await this.reversiGamesRepository.findOneBy({
				id: request.params.game,
			});

			if (game) {
				const _game = await this.reversiGameEntityService.packDetail(game);
				reply.header('Cache-Control', 'public, max-age=3600');
				return await HtmlTemplateService.replyHtml(reply, ReversiGamePage({
					reversiGame: _game,
					...(await this.htmlTemplateService.getCommonData()),
				}));
			} else {
				return await renderBase(reply);
			}
		});

		// 個別お知らせページ
		fastify.get<{ Params: { announcementId: string; } }>('/announcements/:announcementId', async (request, reply) => {
			const announcement = await this.announcementsRepository.findOneBy({
				id: request.params.announcementId,
				userId: IsNull(),
			});

			if (announcement) {
				const _announcement = await this.announcementEntityService.pack(announcement);
				reply.header('Cache-Control', 'public, max-age=3600');
				return await HtmlTemplateService.replyHtml(reply, AnnouncementPage({
					announcement: _announcement,
					...(await this.htmlTemplateService.getCommonData()),
				}));
			} else {
				return await renderBase(reply);
			}
		});
		//#endregion

		//#region noindex pages
		// Tag landing pages are indexable only when they contain enough substantial public notes.
		fastify.get<{ Params: { tag: string; } }>('/tags/:tag', async (request, reply) => {
			const tag = normalizeTag(request.params.tag.trim());
			if (tag === '' || Array.from(tag).length > 64) return await renderBase(reply, { noindex: true });

			const seoNotes = await this.getHomepageSeoNotes(tag);
			const distinctAuthors = new Set(seoNotes.map(note => note.authorUrl));
			if (seoNotes.length < 3 || distinctAuthors.size < 2) {
				return await renderBase(reply, { noindex: true });
			}

			const canonicalUrl = `${this.config.url}/tags/${encodeURIComponent(tag)}`;
			const title = `#${tag}｜摄影作品与拍摄记录`;
			const description = `浏览摄影爱好者围绕 #${tag} 发布的原创作品与拍摄说明。`;

			return await renderBase(reply, {
				title,
				desc: description,
				seoCanonicalUrl: canonicalUrl,
				seoHeading: `#${tag} 摄影作品与拍摄记录`,
				seoText: description,
				seoRecentNotes: seoNotes,
				seoJsonLd: {
					'@context': 'https://schema.org',
					'@type': 'CollectionPage',
					url: canonicalUrl,
					name: title,
					description,
					inLanguage: 'zh-CN',
					mainEntity: {
						'@type': 'ItemList',
						itemListElement: seoNotes.map((note, index) => ({
							'@type': 'ListItem',
							position: index + 1,
							url: note.url,
							name: note.title,
						})),
					},
				},
			});
		});

		// User with Tags
		fastify.get<{ Params: { clip: string; } }>('/user-tags/:tag', async (request, reply) => {
			return await renderBase(reply, { noindex: true });
		});
		//#endregion

		//#region embed pages
		fastify.get<{ Params: { user: string; } }>('/embed/user-timeline/:user', async (request, reply) => {
			reply.removeHeader('X-Frame-Options');

			const user = await this.usersRepository.findOneBy({
				id: request.params.user,
			});

			if (user == null) return;
			if (user.host != null) return;

			const _user = await this.userEntityService.pack(user);

			reply.header('Cache-Control', 'public, max-age=3600');
			return await HtmlTemplateService.replyHtml(reply, BaseEmbed({
				title: this.meta.name ?? 'Misskey',
				...(await this.htmlTemplateService.getCommonData()),
				embedCtxJson: htmlSafeJsonStringify({
					user: _user,
				}),
			}));
		});

		fastify.get<{ Params: { note: string; } }>('/embed/notes/:note', async (request, reply) => {
			reply.removeHeader('X-Frame-Options');

			const note = await this.notesRepository.findOne({
				where: {
					id: request.params.note,
				},
				relations: {
					user: true,
					reply: true,
					renote: true,
				},
			});

			if (note == null) return;
			if (['specified', 'followers'].includes(note.visibility)) return;
			if (note.userHost != null) return;

			const _note = await this.noteEntityService.pack(note, null, { detail: true });

			reply.header('Cache-Control', 'public, max-age=3600');
			return await HtmlTemplateService.replyHtml(reply, BaseEmbed({
				title: this.meta.name ?? 'Misskey',
				...(await this.htmlTemplateService.getCommonData()),
				embedCtxJson: htmlSafeJsonStringify({
					note: _note,
				}),
			}));
		});

		fastify.get<{ Params: { clip: string; } }>('/embed/clips/:clip', async (request, reply) => {
			reply.removeHeader('X-Frame-Options');

			const clip = await this.clipsRepository.findOneBy({
				id: request.params.clip,
				isPublic: true,
			});

			if (clip == null) return;

			const _clip = await this.clipEntityService.pack(clip);

			reply.header('Cache-Control', 'public, max-age=3600');
			return await HtmlTemplateService.replyHtml(reply, BaseEmbed({
				title: this.meta.name ?? 'Misskey',
				...(await this.htmlTemplateService.getCommonData()),
				embedCtxJson: htmlSafeJsonStringify({
					clip: _clip,
				}),
			}));
		});

		fastify.get('/embed/*', async (request, reply) => {
			reply.removeHeader('X-Frame-Options');

			reply.header('Cache-Control', 'public, max-age=3600');
			return await HtmlTemplateService.replyHtml(reply, BaseEmbed({
				title: this.meta.name ?? 'Misskey',
				...(await this.htmlTemplateService.getCommonData()),
			}));
		});

		fastify.get('/_info_card_', async (request, reply) => {
			reply.removeHeader('X-Frame-Options');

			return await HtmlTemplateService.replyHtml(reply, InfoCardPage({
				version: this.config.version,
				config: this.config,
				meta: this.meta,
			}));
		});
		//#endregion

		fastify.get('/bios', async (request, reply) => {
			return await HtmlTemplateService.replyHtml(reply, BiosPage({
				version: this.config.version,
			}));
		});

		fastify.get('/cli', async (request, reply) => {
			return await HtmlTemplateService.replyHtml(reply, CliPage({
				version: this.config.version,
			}));
		});

		fastify.get('/flush', async (request, reply) => {
			let sendHeader = true;

			if (request.headers['origin']) {
				try {
					const originURL = new URL(request.headers['origin']);
					if (originURL.protocol !== 'https:') { // Clear-Site-Data only supports https
						sendHeader = false;
					}
					if (originURL.host !== configUrl.host) {
						sendHeader = false;
					}
				} catch {
					// `Origin: null` など
					sendHeader = false;
				}
			}

			// このページがサブリソースとして（fetchなど経由で）読み込まれた場合には送出しない
			const secFetchDest = request.headers['sec-fetch-dest'];
			if (secFetchDest != null && secFetchDest !== 'document') {
				sendHeader = false;
			}
			const secFetchMode = request.headers['sec-fetch-mode'];
			if (secFetchMode != null && secFetchMode !== 'navigate') {
				sendHeader = false;
			}

			if (sendHeader) {
				reply.header('Clear-Site-Data', '"*"');
			}
			reply.header('Set-Cookie', 'http-flush-failed=1; Path=/flush; Max-Age=60');
			return await HtmlTemplateService.replyHtml(reply, FlushPage());
		});

		// streamingに非WebSocketリクエストが来た場合にbase htmlをキャシュ付きで返すと、Proxy等でそのパスがキャッシュされておかしくなる
		fastify.get('/streaming', async (request, reply) => {
			reply.code(503);
			reply.header('Cache-Control', 'private, max-age=0');
		});

		// Keep homepage SEO signals in metadata without adding visible fallback content above the app.
		fastify.get('/', async (_request, reply) => {
			const title = `${this.meta.name ?? 'CaptRAW 写真部'}｜摄影作品与作品集分享社区`;
			const description = '面向中文摄影爱好者的原创影像社区，分享摄影作品、整理个人作品集、发布摄影文章，并交流拍摄场景、器材选择与创作过程。';

			return await renderBase(reply, {
				title,
				desc: description,
				seoCanonicalUrl: `${this.config.url}/`,
				seoJsonLd: {
					'@context': 'https://schema.org',
					'@type': 'WebSite',
					name: this.meta.name ?? 'CaptRAW 写真部',
					url: `${this.config.url}/`,
					description,
					inLanguage: 'zh-CN',
				},
			});
		});

		fastify.get('/about', async (_request, reply) => {
			const name = this.meta.name ?? 'CaptRAW 写真部';
			const aboutText = [
				this.meta.description?.replace(/\s+/g, ' ').trim(),
				'CaptRAW 写真部面向中文摄影爱好者，提供摄影作品分享、个人作品集整理与拍摄经验交流。',
			].filter((text): text is string => text != null && text !== '').join('\n\n');
			const aboutCharacters = Array.from(aboutText);
			const description = `${aboutCharacters.slice(0, 159).join('')}${aboutCharacters.length > 159 ? '…' : ''}`;
			const canonicalUrl = `${this.config.url}/about`;
			const title = `关于 ${name}｜中文摄影作品与作品集社区`;

			return await renderBase(reply, {
				title,
				desc: description,
				seoCanonicalUrl: canonicalUrl,
				seoHeading: `关于 ${name}`,
				seoText: aboutText,
				seoJsonLd: {
					'@context': 'https://schema.org',
					'@type': 'AboutPage',
					url: canonicalUrl,
					name: title,
					description,
					inLanguage: 'zh-CN',
					isPartOf: {
						'@type': 'WebSite',
						name,
						url: `${this.config.url}/`,
					},
				},
				seoLinks: [{ url: `${this.config.url}/`, label: `返回 ${name} 首页` }],
			});
		});

		fastify.get('/gallery', async (_request, reply) => {
			const seoGalleries = await this.getGallerySeoNotes();
			const distinctAuthors = new Set(seoGalleries.map(gallery => gallery.authorUrl));
			if (seoGalleries.length < 3 || distinctAuthors.size < 2) {
				return await renderBase(reply, { noindex: true });
			}

			const name = this.meta.name ?? 'CaptRAW 写真部';
			const canonicalUrl = `${this.config.url}/gallery`;
			const title = `摄影作品集｜${name}｜中文摄影作品分享`;
			const description = '浏览中文摄影爱好者整理的原创摄影作品集，查看照片、创作者资料与拍摄说明。';

			return await renderBase(reply, {
				title,
				desc: description,
				seoCanonicalUrl: canonicalUrl,
				seoHeading: `${name} 摄影作品集`,
				seoText: description,
				seoRecentHeading: '近期原创摄影作品集',
				seoRecentNotes: seoGalleries,
				seoJsonLd: {
					'@context': 'https://schema.org',
					'@type': 'CollectionPage',
					url: canonicalUrl,
					name: title,
					description,
					inLanguage: 'zh-CN',
					mainEntity: {
						'@type': 'ItemList',
						itemListElement: seoGalleries.map((gallery, index) => ({
							'@type': 'ListItem',
							position: index + 1,
							url: gallery.url,
							name: gallery.title,
						})),
					},
				},
			});
		});

		// Render base html for all requests
		fastify.get('*', async (request, reply) => {
			const pathname = request.url.split('?')[0]?.toLowerCase() ?? '';
			const pathSegments = pathname.split('/').filter(Boolean);
			const hasHiddenFileSegment = pathSegments.some(segment => segment.startsWith('.') && segment !== '.well-known');
			const isInfrastructureProbe = /^\/(?:actuator|proc|sys|dev|etc|var\/log|root|home|run\/secrets|server-status|server-info|cgi-bin|wp-admin|phpmyadmin|model|userfiles)(?:\/|$)/u.test(pathname);
			const isSensitiveArtifact = /(?:^|\/)(?:env(?:\.[^/]*)?|secrets?(?:\.[^/]*)?|credentials?(?:\.[^/]*)?|amplify_outputs\.json|google-service-account\.json|[^/]+\.(?:php\d*|bak|old|orig|backup|sql|sqlite|db|pem|key|crt|p12|pfx|zip|tar|tgz|gz|7z|log|conf|ini|yml|yaml|toml))(?:$|\/)/u.test(pathname);
			if (hasHiddenFileSegment || isInfrastructureProbe || isSensitiveArtifact) {
				return await reply.code(404).type('text/plain').send('Not Found');
			}

			return await renderBase(reply, { noindex: true });
		});

		fastify.setErrorHandler<FastifyError>(async (error, request, reply) => {
			const errId = randomUUID();
			this.clientLoggerService.logger.error(`Internal error occurred in ${request.routeOptions.url}: ${error.message}`, {
				path: request.routeOptions.url,
				params: request.params,
				query: request.query,
				code: error.name,
				stack: error.stack,
				id: errId,
			});
			reply.code(500);
			reply.header('Cache-Control', 'max-age=10, must-revalidate');
			return await HtmlTemplateService.replyHtml(reply, ErrorPage({
				code: error.code,
				id: errId,
			}));
		});

		done();
	}
}
