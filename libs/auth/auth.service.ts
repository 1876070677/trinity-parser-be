import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHmac } from 'crypto';
import { JwtPayload, LoginTicketPayload } from './jwt.payload';

export const LOGIN_TICKET_COOKIE = 'lt';
export const LOGIN_TICKET_TTL_SECONDS = 5 * 60;

@Injectable()
export class AuthService {
  constructor(private readonly jwtService: JwtService) {}

  generateToken(csrf: string, uid: string): string {
    const payload: JwtPayload = { typ: 'access', csrf, uid };
    return this.jwtService.sign(payload);
  }

  verifyToken(token: string): JwtPayload | null {
    try {
      const decoded = this.jwtService.verify<JwtPayload>(token);
      return decoded;
    } catch {
      return null;
    }
  }

  // 로그인 id → 익명 uid (원문 id는 토큰에 담지 않음)
  deriveUid(loginId: string): string {
    const secret = process.env.ANON_ID_SECRET;
    if (!secret) {
      throw new Error('ANON_ID_SECRET 환경변수가 설정되지 않았습니다.');
    }
    const normalized = loginId.trim().toLowerCase();
    return createHmac('sha256', secret).update(normalized).digest('hex');
  }

  generateLoginTicket(uid: string): string {
    const payload: LoginTicketPayload = { typ: 'login_ticket', uid };
    return this.jwtService.sign(payload, {
      expiresIn: LOGIN_TICKET_TTL_SECONDS,
    });
  }

  // 서명·만료·용도(typ)를 모두 확인하고 uid를 반환
  verifyLoginTicket(ticket: string): string | null {
    try {
      const decoded = this.jwtService.verify<LoginTicketPayload>(ticket);
      if (decoded.typ !== 'login_ticket' || !decoded.uid) {
        return null;
      }
      return decoded.uid;
    } catch {
      return null;
    }
  }
}
