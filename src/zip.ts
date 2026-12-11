import { crc32, deflateRawSync } from 'node:zlib'

export interface ZipEntry {
	name: string
	data: Buffer
}

/** A plain zip (deflate, no zip64): enough for a report of a few MB. */
export function zip(entries: ZipEntry[], date = new Date()): Buffer {
	const dosTime =
		(date.getHours() << 11) |
		(date.getMinutes() << 5) |
		Math.floor(date.getSeconds() / 2)
	const dosDate =
		((date.getFullYear() - 1980) << 9) |
		((date.getMonth() + 1) << 5) |
		date.getDate()
	const locals: Buffer[] = []
	const centrals: Buffer[] = []
	let offset = 0
	for (const { name, data } of entries) {
		const nameBuf = Buffer.from(name, 'utf8')
		const deflated = deflateRawSync(data)
		const stored = deflated.length >= data.length
		const body = stored ? data : deflated
		const crc = crc32(data)
		const fields = (h: Buffer, at: number) => {
			h.writeUInt16LE(20, at) // version needed
			h.writeUInt16LE(0x0800, at + 2) // UTF-8 names
			h.writeUInt16LE(stored ? 0 : 8, at + 4)
			h.writeUInt16LE(dosTime, at + 6)
			h.writeUInt16LE(dosDate, at + 8)
			h.writeUInt32LE(crc, at + 10)
			h.writeUInt32LE(body.length, at + 14)
			h.writeUInt32LE(data.length, at + 18)
			h.writeUInt16LE(nameBuf.length, at + 22)
		}
		const local = Buffer.alloc(30)
		local.writeUInt32LE(0x04034b50, 0)
		fields(local, 4)
		const central = Buffer.alloc(46)
		central.writeUInt32LE(0x02014b50, 0)
		central.writeUInt16LE(20, 4) // version made by
		fields(central, 6)
		central.writeUInt32LE(offset, 42)
		locals.push(local, nameBuf, body)
		centrals.push(central, nameBuf)
		offset += local.length + nameBuf.length + body.length
	}
	const cd = Buffer.concat(centrals)
	const end = Buffer.alloc(22)
	end.writeUInt32LE(0x06054b50, 0)
	end.writeUInt16LE(entries.length, 8)
	end.writeUInt16LE(entries.length, 10)
	end.writeUInt32LE(cd.length, 12)
	end.writeUInt32LE(offset, 16)
	return Buffer.concat([...locals, cd, end])
}
