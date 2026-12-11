import { open } from 'node:fs/promises'
import { inflateRawSync } from 'node:zlib'

import { ApkUnreadable } from './errors.ts'

export interface ApkInfo {
	appId: string
	versionName: string
	versionCode: number
}

/** Read the app id and version from an APK's binary AndroidManifest.xml. */
export async function readApk(file: string): Promise<ApkInfo> {
	const manifest = await readZipEntry(file, 'AndroidManifest.xml')
	if (!manifest)
		throw new ApkUnreadable({ file, reason: 'no AndroidManifest.xml' })
	const info = parseManifest(manifest)
	if (!info)
		throw new ApkUnreadable({ file, reason: 'manifest has no version' })
	return info
}

/** One stored or deflated entry, found through the central directory. */
async function readZipEntry(
	file: string,
	name: string,
): Promise<Buffer | undefined> {
	const fh = await open(file, 'r')
	try {
		const { size } = await fh.stat()
		const tailLen = Math.min(size, 65_557)
		const tail = Buffer.alloc(tailLen)
		await fh.read(tail, 0, tailLen, size - tailLen)
		const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
		if (eocd < 0) throw new ApkUnreadable({ file, reason: 'not a zip file' })
		const cdSize = tail.readUInt32LE(eocd + 12)
		const cdOffset = tail.readUInt32LE(eocd + 16)
		const cd = Buffer.alloc(cdSize)
		await fh.read(cd, 0, cdSize, cdOffset)
		for (let p = 0; p + 46 <= cd.length;) {
			if (cd.readUInt32LE(p) !== 0x02014b50) break
			const method = cd.readUInt16LE(p + 10)
			const compSize = cd.readUInt32LE(p + 20)
			const nameLen = cd.readUInt16LE(p + 28)
			const extraLen = cd.readUInt16LE(p + 30)
			const commentLen = cd.readUInt16LE(p + 32)
			const localOffset = cd.readUInt32LE(p + 42)
			const entryName = cd.toString('utf8', p + 46, p + 46 + nameLen)
			p += 46 + nameLen + extraLen + commentLen
			if (entryName !== name) continue
			const local = Buffer.alloc(30)
			await fh.read(local, 0, 30, localOffset)
			const dataStart =
				localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28)
			const data = Buffer.alloc(compSize)
			await fh.read(data, 0, compSize, dataStart)
			if (method === 0) return data
			if (method === 8) return inflateRawSync(data)
			throw new ApkUnreadable({ file, reason: `compression ${method}` })
		}
		return undefined
	} finally {
		await fh.close()
	}
}

const RES_STRING_POOL = 0x0001
const RES_XML_RESOURCE_MAP = 0x0180
const RES_XML_START_ELEMENT = 0x0102
const ATTR_VERSION_CODE = 0x0101021b
const ATTR_VERSION_NAME = 0x0101021c
const TYPE_STRING = 0x03

/** Android's binary XML: read the <manifest> element's package and version attributes. */
export function parseManifest(buf: Buffer): ApkInfo | undefined {
	let strings: string[] = []
	let resIds: number[] = []
	for (let p = buf.readUInt16LE(2); p + 8 <= buf.length;) {
		const type = buf.readUInt16LE(p)
		const headerSize = buf.readUInt16LE(p + 2)
		const size = buf.readUInt32LE(p + 4)
		if (size < 8) return undefined
		if (type === RES_STRING_POOL) strings = readStringPool(buf, p)
		else if (type === RES_XML_RESOURCE_MAP) {
			resIds = []
			for (let i = p + headerSize; i < p + size; i += 4)
				resIds.push(buf.readUInt32LE(i))
		} else if (type === RES_XML_START_ELEMENT) {
			const el = p + 16
			if (strings[buf.readUInt32LE(el + 4)] === 'manifest') {
				const attrStart = buf.readUInt16LE(el + 8)
				const attrSize = buf.readUInt16LE(el + 10)
				const count = buf.readUInt16LE(el + 12)
				const out: Partial<ApkInfo> = {}
				for (let i = 0; i < count; i++) {
					const a = el + attrStart + i * attrSize
					const nameIdx = buf.readUInt32LE(a + 4)
					const raw = buf.readInt32LE(a + 8)
					const dataType = buf.readUInt8(a + 15)
					const data = buf.readUInt32LE(a + 16)
					const name = strings[nameIdx]
					const resId = resIds[nameIdx]
					const str =
						raw >= 0
							? strings[raw]
							: dataType === TYPE_STRING
								? strings[data]
								: undefined
					if (name === 'package' && str) out.appId = str
					else if (name === 'versionName' || resId === ATTR_VERSION_NAME)
						out.versionName = str ?? String(data)
					else if (name === 'versionCode' || resId === ATTR_VERSION_CODE)
						out.versionCode = data
				}
				if (
					out.appId &&
					out.versionName !== undefined &&
					out.versionCode !== undefined
				)
					return out as ApkInfo
				return undefined
			}
		}
		p += size
	}
	return undefined
}

function readStringPool(buf: Buffer, p: number): string[] {
	const count = buf.readUInt32LE(p + 8)
	const utf8 = (buf.readUInt32LE(p + 16) & (1 << 8)) !== 0
	const stringsStart = p + buf.readUInt32LE(p + 20)
	const offsets = p + buf.readUInt16LE(p + 2)
	const out: string[] = []
	for (let i = 0; i < count; i++) {
		let s = stringsStart + buf.readUInt32LE(offsets + i * 4)
		if (utf8) {
			s += buf[s]! & 0x80 ? 2 : 1 // length in UTF-16 units, unused
			let len = buf[s]!
			if (len & 0x80) len = ((len & 0x7f) << 8) | buf[++s]!
			s++
			out.push(buf.toString('utf8', s, s + len))
		} else {
			let len = buf.readUInt16LE(s)
			s += 2
			if (len & 0x8000) {
				len = ((len & 0x7fff) << 16) | buf.readUInt16LE(s)
				s += 2
			}
			out.push(buf.toString('utf16le', s, s + len * 2))
		}
	}
	return out
}
