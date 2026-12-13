// 앱 세션용 액세스 토큰
export interface JwtPayload {
  // 토큰 용도 구분 (로그인 티켓과 혼용 방지). 이 필드 도입 전 발급된 토큰에는 없음
  typ?: 'access';
  csrf: string;
  uid: string;
}

// 로그인 2단계 → 3단계 사이에 uid를 전달하는 단기 티켓
export interface LoginTicketPayload {
  typ: 'login_ticket';
  uid: string;
}
