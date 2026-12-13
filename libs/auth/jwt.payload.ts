// 앱 세션용 액세스 토큰
export interface JwtPayload {
  csrf: string;
  uid: string;
}

// 로그인 2단계 → 3단계 사이에 uid를 전달하는 단기 티켓
export interface LoginTicketPayload {
  typ: 'login_ticket';
  uid: string;
}
