import { BadRequestException } from '@nestjs/common';
import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import { mkdirSync } from 'fs';
import { unlink } from 'fs/promises';
import { basename, join } from 'path';
import { randomUUID } from 'crypto';
import { diskStorage } from 'multer';

export const CONTRIBUTOR_IMG_DIR = join(
  process.cwd(),
  'uploads',
  'contributors',
);
export const CONTRIBUTOR_IMG_URL_PREFIX = '/uploads/contributors';
export const CONTRIBUTOR_IMG_MAX_SIZE = 5 * 1024 * 1024; // 5MB

const MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

mkdirSync(CONTRIBUTOR_IMG_DIR, { recursive: true });

export const contributorImageMulterOptions: MulterOptions = {
  storage: diskStorage({
    destination: CONTRIBUTOR_IMG_DIR,
    filename: (_req, file, callback) => {
      const ext = MIME_TO_EXT[file.mimetype];
      if (!ext) {
        callback(
          new BadRequestException('지원하지 않는 이미지 형식입니다.'),
          '',
        );
        return;
      }
      callback(null, `${randomUUID()}${ext}`);
    },
  }),
  limits: { fileSize: CONTRIBUTOR_IMG_MAX_SIZE },
  fileFilter: (_req, file, callback) => {
    // 브라우저는 파일을 선택하지 않은 <input type="file">도 빈 파일 파트로 전송하므로
    // (updateContributor에서 이미지를 바꾸지 않는 경우) 이 경우는 조용히 무시한다.
    if (!file.originalname) {
      callback(null, false);
      return;
    }
    if (!MIME_TO_EXT[file.mimetype]) {
      callback(
        new BadRequestException('지원하지 않는 이미지 형식입니다.'),
        false,
      );
      return;
    }
    callback(null, true);
  },
};

export function contributorImgUrl(filename: string): string {
  return `${CONTRIBUTOR_IMG_URL_PREFIX}/${filename}`;
}

export async function deleteContributorImageFile(
  imgUrl: string | null | undefined,
): Promise<void> {
  if (!imgUrl || !imgUrl.startsWith(`${CONTRIBUTOR_IMG_URL_PREFIX}/`)) {
    return;
  }
  const filePath = join(CONTRIBUTOR_IMG_DIR, basename(imgUrl));
  try {
    await unlink(filePath);
  } catch {
    // 파일이 이미 없으면 무시
  }
}
