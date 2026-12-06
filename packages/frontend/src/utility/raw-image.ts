/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

const CAMERA_RAW_EXTENSIONS = new Set([
	'3fr', 'ari', 'arw', 'bay', 'cap', 'cr2', 'cr3', 'crw', 'cs1', 'dc2', 'dcr', 'dng', 'drf', 'eip', 'erf', 'fff',
	'gpr', 'iiq', 'k25', 'kdc', 'mdc', 'mef', 'mos', 'mrw', 'nef', 'nrw', 'obm', 'orf', 'ori', 'pef', 'ptx', 'pxn',
	'raf', 'raw', 'rdc', 'rw2', 'rwl', 'sr2', 'srf', 'srw', 'sti', 'x3f',
]);

export function isCameraRawFile(file: Pick<File, 'name'>): boolean {
	const extension = file.name.split('.').pop()?.toLowerCase();
	return extension != null && CAMERA_RAW_EXTENSIONS.has(extension);
}

function copyArrayBuffer(data: Uint8Array): ArrayBuffer {
	const copy = new Uint8Array(data.byteLength);
	copy.set(data);
	return copy.buffer;
}

async function rgbToPng(data: Uint8Array | Uint16Array, width: number, height: number, colors: number, bits: number): Promise<Blob> {
	if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || colors < 3) {
		throw new Error('LibRaw returned invalid image dimensions or color channels');
	}

	const pixelCount = width * height;
	if (!Number.isSafeInteger(pixelCount) || data.length < pixelCount * colors) {
		throw new Error('LibRaw returned incomplete image data');
	}

	const rgba = new Uint8ClampedArray(pixelCount * 4);
	const scale = bits === 16 ? 255 / 65535 : 1;
	for (let source = 0, destination = 0; destination < rgba.length; source += colors, destination += 4) {
		rgba[destination] = data[source] * scale;
		rgba[destination + 1] = data[source + 1] * scale;
		rgba[destination + 2] = data[source + 2] * scale;
		rgba[destination + 3] = 255;
	}

	const canvas = window.document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d');
	if (context == null) throw new Error('Canvas is unavailable');
	context.putImageData(new ImageData(rgba, width, height), 0, 0);

	return new Promise((resolve, reject) => {
		canvas.toBlob(blob => {
			if (blob == null) {
				reject(new Error('Failed to encode decoded RAW image'));
			} else {
				resolve(blob);
			}
		}, 'image/png');
	});
}

/**
 * Use the camera's embedded JPEG rendering when available, then develop the sensor data with LibRaw.
 * The callback exposes worker disposal so a user can cancel long-running conversions.
 */
export async function decodeCameraRawPreview(file: File, onDispose?: (dispose: (() => void) | null) => void): Promise<Blob> {
	const { default: LibRaw } = await import('libraw-wasm');
	const decoder = new LibRaw();
	let disposed = false;
	const dispose = () => {
		if (disposed) return;
		disposed = true;
		decoder.dispose();
	};
	onDispose?.(dispose);

	try {
		await decoder.open(new Uint8Array(await file.arrayBuffer()), {
			outputColor: 1,
			outputBps: 8,
			useCameraWb: true,
			useCameraMatrix: 3,
			userQual: 3,
			useFujiRotate: -1,
		});

		let thumbnail: Awaited<ReturnType<typeof decoder.thumbnailData>>;
		try {
			thumbnail = await decoder.thumbnailData();
		} catch {
			// Some RAW formats do not expose a usable embedded preview; develop the sensor data below.
		}
		if (thumbnail?.format === 'jpeg' && thumbnail.data.byteLength > 0) {
			return new Blob([copyArrayBuffer(thumbnail.data)], { type: 'image/jpeg' });
		}

		if (thumbnail?.format === 'bitmap' && thumbnail.data.byteLength >= thumbnail.width * thumbnail.height * 3) {
			return rgbToPng(thumbnail.data, thumbnail.width, thumbnail.height, 3, 8);
		}

		const image = await decoder.imageData();
		if (image == null) throw new Error('LibRaw did not return a developed image');
		return rgbToPng(image.data, image.width, image.height, image.colors, image.bits);
	} finally {
		dispose();
		onDispose?.(null);
	}
}
