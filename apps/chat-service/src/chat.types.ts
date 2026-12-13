// 클라이언트로 내보내는 메시지 형태 (uid 미포함)
export interface ChatMessageItem {
  id: string;
  displayId: string;
  content: string;
  createdAt: Date;
}

export interface ChatHistoryRequest {
  cursor?: string;
  limit?: number;
}

// 재연결 시 놓친 메시지 조회: afterId 이후 메시지를 오래된 순으로
export interface ChatSinceRequest {
  afterId?: string;
  limit?: number;
}

export interface ChatSinceResponse {
  data: ChatMessageItem[];
  meta: {
    // true면 마지막 메시지 id를 afterId로 다시 요청
    hasMore: boolean;
  };
}

export interface ChatHistoryResponse {
  data: ChatMessageItem[];
  meta: {
    hasNextPage: boolean;
    nextCursor: string | null;
  };
}

export type ChatErrorCode = 'ANCHOR_NOT_FOUND';

export type ChatAck<T = undefined> =
  | ({ success: true } & (T extends undefined ? object : { data: T }))
  | { success: false; message: string; code?: ChatErrorCode };

// 서버 → 클라이언트 이벤트
export interface ServerToClientEvents {
  session: (data: { displayId: string }) => void;
  message: (message: ChatMessageItem) => void;
  // 현재 참여 인원 (uid 기준 중복 제거)
  presence: (data: { count: number }) => void;
  // 연결 중 발생하는 오류 (토큰 만료). 직후 서버가 연결을 끊음
  error: (data: { message: string; code: 'TOKEN_EXPIRED' }) => void;
}

// 소켓에 저장하는 인증 정보
export interface ChatSocketData {
  uid: string;
  displayId: string;
  // 액세스 토큰 만료 시각 (unix seconds)
  exp?: number;
}

// handshake 거부 시 connect_error의 err.data
export interface ChatConnectErrorData {
  code: 'UNAUTHORIZED';
}
