import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Res,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ClientKafka } from '@nestjs/microservices';
import { FileInterceptor } from '@nestjs/platform-express';
import type { CookieOptions, Request, Response } from 'express';
import { Kafka } from 'kafkajs';
import { lastValueFrom } from 'rxjs';
import {
  AuthResponse,
  LoginFormResponse,
  LoginResponse,
  UserInfoResponse,
  SubjectInfoResponse,
  GradeResponse,
} from '@libs/types';
import {
  AuthGuard,
  LOGIN_TICKET_COOKIE,
  LOGIN_TICKET_TTL_SECONDS,
} from '@libs/auth';
import { ApiGatewayService } from './api-gateway.service';
import { ManagementAuthGuard } from './guards/management-auth.guard';
import {
  CreatePostDto,
  CreateAdminPostDto,
  ListPostsDto,
  ListPostsResponseDto,
  CreateContributorDto,
  UpdateContributorDto,
  ContributorItem,
  ListContributorsResponseDto,
} from '@libs/dto';
import {
  contributorImageMulterOptions,
  contributorImgUrl,
  deleteContributorImageFile,
} from './config/contributor-image.config';

@Controller()
export class ApiGatewayController {
  constructor(
    private readonly apiGatewayService: ApiGatewayService,
    @Inject('USER_SERVICE') private readonly userClient: ClientKafka,
    @Inject('MANAGEMENT_SERVICE')
    private readonly managementClient: ClientKafka,
    @Inject('PARSING_SERVICE') private readonly parsingClient: ClientKafka,
    @Inject('BOARD_SERVICE') private readonly boardClient: ClientKafka,
  ) {}

  async onModuleInit() {
    const userTopics = [
      'user.loginForm',
      'user.auth',
      'user.login',
      'user.logout',
      'user.userInfo',
    ];
    const managementTopics = [
      'management.getLoginCount',
      'management.login',
      'management.logout',
      'management.validateSession',
      'management.getShtmYyyy',
      'management.setShtmYyyy',
      'management.listContributors',
      'management.createContributor',
      'management.updateContributor',
      'management.deleteContributor',
    ];
    const parsingTopics = ['parsing.subjectInfo', 'parsing.grade'];
    const boardTopics = [
      'board.createPost',
      'board.createAdminPost',
      'board.deletePost',
      'board.likePost',
      'board.listPosts',
    ];
    const allTopics = [
      ...userTopics,
      ...managementTopics,
      ...parsingTopics,
      ...boardTopics,
    ];

    // Kafka admin으로 reply 토픽 생성
    const kafka = new Kafka({
      clientId: 'api-gateway-admin',
      brokers: (process.env.KAFKA_BROKER ?? 'localhost:9092').split(','),
    });
    const admin = kafka.admin();
    await admin.connect();

    // reply 토픽들을 개별적으로 생성
    const createdTopics: string[] = [];
    for (const topic of allTopics) {
      const replyTopic = `${topic}.reply`;
      try {
        const created = await admin.createTopics({
          topics: [
            { topic: replyTopic, numPartitions: 1, replicationFactor: 3 },
          ],
        });
        if (created) {
          createdTopics.push(replyTopic);
        } else {
          console.log(`토픽 이미 존재: ${replyTopic}`);
        }
      } catch (error) {
        console.log(`토픽 생성 실패 ${replyTopic}:`, error);
      }
    }
    if (createdTopics.length > 0) {
      console.log(`Created reply topics: ${createdTopics.join(', ')}`);
    }
    await admin.disconnect();

    // Gateway가 응답을 받을 토픽들을 구독
    userTopics.forEach((topic) => this.userClient.subscribeToResponseOf(topic));
    managementTopics.forEach((topic) =>
      this.managementClient.subscribeToResponseOf(topic),
    );
    parsingTopics.forEach((topic) =>
      this.parsingClient.subscribeToResponseOf(topic),
    );
    boardTopics.forEach((topic) =>
      this.boardClient.subscribeToResponseOf(topic),
    );
    await this.userClient.connect();
    await this.managementClient.connect();
    await this.parsingClient.connect();
    await this.boardClient.connect();
  }

  @Get()
  getHello(): string {
    return this.apiGatewayService.getHello();
  }

  // 1단계: samlRequest 획득
  @Post('api/login-form')
  async loginForm(@Res() res: Response): Promise<void> {
    const result = await lastValueFrom(
      this.userClient.send<LoginFormResponse>('user.loginForm', {}),
    );

    // 학교 서버 쿠키들을 우리 도메인으로 재설정
    this.setSchoolCookies(res, result.cookies);

    // samlRequest를 body로 반환
    res.json({ success: true, samlRequest: result.samlRequest });
  }

  // 2단계: id/password로 SAMLResponse 획득
  @Post('api/auth')
  async auth(
    @Req() req: Request,
    @Body() authData: { id: string; password: string; samlRequest: string },
    @Res() res: Response,
  ): Promise<void> {
    // 쿠키에서 학교 쿠키 추출
    const reqCookies = (req.cookies ?? {}) as Record<string, string>;
    const cookies = this.extractSchoolCookies(reqCookies);

    const result = await lastValueFrom(
      this.userClient.send<AuthResponse>('user.auth', {
        id: authData.id,
        password: authData.password,
        samlRequest: authData.samlRequest,
        cookies,
      }),
    );

    // 학교 서버 쿠키들을 우리 도메인으로 재설정
    this.setSchoolCookies(res, result.cookies);

    // uid 티켓은 JS에서 읽을 수 없는 쿠키로만 전달
    res.cookie(LOGIN_TICKET_COOKIE, result.loginTicket, {
      ...this.loginTicketCookieOptions(),
      maxAge: LOGIN_TICKET_TTL_SECONDS * 1000,
    });

    // samlResponse를 body로 반환
    res.json({ success: true, samlResponse: result.samlResponse });
  }

  // 3단계: csrf 토큰 획득
  @Post('api/login')
  async login(
    @Req() req: Request,
    @Body() body: { samlResponse: string },
    @Res() res: Response,
  ): Promise<void> {
    // 쿠키에서 학교 쿠키 추출
    const reqCookies = (req.cookies ?? {}) as Record<string, string>;
    const cookies = this.extractSchoolCookies(reqCookies);

    const result = await lastValueFrom(
      this.userClient.send<LoginResponse>('user.login', {
        samlResponse: body.samlResponse,
        cookies,
        loginTicket: reqCookies[LOGIN_TICKET_COOKIE],
      }),
    );

    // 브라우저에서 티켓 쿠키 제거 (서버 측 재사용 차단은 없으며, 5분 만료로만 제한됨)
    res.clearCookie(LOGIN_TICKET_COOKIE, this.loginTicketCookieOptions());

    // csrf를 쿠키로 설정
    res.cookie('csrf', result.csrf, { httpOnly: true });

    // 학교 서버 쿠키들을 우리 도메인으로 재설정
    this.setSchoolCookies(res, result.cookies);

    res.json({ success: true, accessToken: result.accessToken });
  }

  // 4단계: 로그아웃
  @Post('api/logout')
  async logout(@Req() req: Request, @Res() res: Response): Promise<void> {
    const reqCookies = (req.cookies ?? {}) as Record<string, string>;
    const csrf = reqCookies['csrf'] ?? '';
    const cookies = this.extractSchoolCookies(reqCookies);

    await lastValueFrom(
      this.userClient.send<{ success: boolean }>('user.logout', {
        csrf,
        cookies,
      }),
    );

    // 모든 쿠키 정리
    Object.keys(reqCookies).forEach((name) => {
      res.clearCookie(name);
    });

    res.json({ success: true });
  }

  // 5단계: 사용자 정보 조회
  @Get('api/user-info')
  async getUserInfo(@Req() req: Request, @Res() res: Response): Promise<void> {
    const reqCookies = (req.cookies ?? {}) as Record<string, string>;
    const csrf = reqCookies['csrf'] ?? '';
    const cookies = this.extractSchoolCookies(reqCookies);

    const result = await lastValueFrom(
      this.userClient.send<UserInfoResponse>('user.userInfo', {
        csrf,
        cookies,
      }),
    );

    res.json({ success: true, userInfo: result.userInfo });
  }

  // 로그인 카운트 조회
  @Get('api/login-count')
  async getLoginCount(): Promise<{ success: boolean; count: number }> {
    const result = await lastValueFrom(
      this.managementClient.send<{ count: number }>(
        'management.getLoginCount',
        {},
      ),
    );

    return { success: true, count: result.count };
  }

  // 관리자 로그인
  @Post('api/mng/login')
  async mngLogin(
    @Body() loginData: { id: string; password: string },
    @Res() res: Response,
  ): Promise<void> {
    const result = await lastValueFrom(
      this.managementClient.send<{
        success: boolean;
        sessionId?: string;
        message?: string;
      }>('management.login', loginData),
    );

    if (result.success && result.sessionId) {
      res.cookie('mng_session', result.sessionId, { httpOnly: true });
      res.json({ success: true });
    } else {
      res.status(401).json({ success: false, message: result.message });
    }
  }

  // shtm, yyyy 조회 (관리자 전용)
  @Get('api/mng/shtmYyyy')
  async getShtmYyyy(@Req() req: Request, @Res() res: Response): Promise<void> {
    const reqCookies = (req.cookies ?? {}) as Record<string, string>;
    const sessionId = reqCookies['mng_session'] ?? '';

    if (!sessionId) {
      res.status(401).json({ success: false, message: 'Not authenticated' });
      return;
    }

    const { valid } = await lastValueFrom(
      this.managementClient.send<{ valid: boolean }>(
        'management.validateSession',
        { sessionId },
      ),
    );

    if (!valid) {
      res.status(401).json({ success: false, message: 'Invalid session' });
      return;
    }

    const result = await lastValueFrom(
      this.managementClient.send<{ shtm: string | null; yyyy: string | null }>(
        'management.getShtmYyyy',
        {},
      ),
    );

    res.json({ success: true, ...result });
  }

  // shtm, yyyy 설정 (관리자 전용)
  @Post('api/mng/shtmYyyy')
  async setShtmYyyy(
    @Req() req: Request,
    @Body() body: { shtm: string; yyyy: string },
    @Res() res: Response,
  ): Promise<void> {
    const reqCookies = (req.cookies ?? {}) as Record<string, string>;
    const sessionId = reqCookies['mng_session'] ?? '';

    if (!sessionId) {
      res.status(401).json({ success: false, message: 'Not authenticated' });
      return;
    }

    const { valid } = await lastValueFrom(
      this.managementClient.send<{ valid: boolean }>(
        'management.validateSession',
        { sessionId },
      ),
    );

    if (!valid) {
      res.status(401).json({ success: false, message: 'Invalid session' });
      return;
    }

    const result = await lastValueFrom(
      this.managementClient.send<{ success: boolean }>(
        'management.setShtmYyyy',
        { shtm: body.shtm, yyyy: body.yyyy },
      ),
    );

    res.json(result);
  }

  // 관리자 로그아웃
  @Post('api/mng/logout')
  async mngLogout(@Req() req: Request, @Res() res: Response): Promise<void> {
    const reqCookies = (req.cookies ?? {}) as Record<string, string>;
    const sessionId = reqCookies['mng_session'] ?? '';

    if (sessionId) {
      await lastValueFrom(
        this.managementClient.send<{ success: boolean }>('management.logout', {
          sessionId,
        }),
      );
    }

    res.clearCookie('mng_session');
    res.json({ success: true });
  }

  // 과목 정보 조회
  @Post('api/parsing/subjectInfo')
  async getSubjectInfo(
    @Req() req: Request,
    @Body()
    body: {
      sujtNo: string;
      classNo: string;
      campFg: string;
      shtm: string;
      yyyy: string;
    },
    @Res() res: Response,
  ): Promise<void> {
    const reqCookies = (req.cookies ?? {}) as Record<string, string>;
    const csrf = reqCookies['csrf'] ?? '';
    const cookies = this.extractSchoolCookies(reqCookies);

    try {
      const result = await lastValueFrom(
        this.parsingClient.send<SubjectInfoResponse>('parsing.subjectInfo', {
          csrf,
          cookies,
          sujtNo: body.sujtNo,
          classNo: body.classNo,
          campFg: body.campFg,
          shtm: body.shtm,
          yyyy: body.yyyy,
        }),
      );

      res.json({ success: true, subjectInfo: result });
    } catch (error) {
      const statusCode = (error as { statusCode?: number })?.statusCode ?? 500;
      const message =
        (error as { message?: string })?.message ?? 'Internal server error';
      res.status(statusCode).json({ success: false, message });
    }
  }

  // 성적 조회
  @Post('api/parsing/grade')
  async getGrades(
    @Req() req: Request,
    @Body()
    body: {
      campFg: string;
      shtmYyyy: string;
      shtmFg: string;
      stdNo: string;
    },
    @Res() res: Response,
  ): Promise<void> {
    const reqCookies = (req.cookies ?? {}) as Record<string, string>;
    const csrf = reqCookies['csrf'] ?? '';
    const cookies = this.extractSchoolCookies(reqCookies);

    try {
      const result = await lastValueFrom(
        this.parsingClient.send<GradeResponse>('parsing.grade', {
          csrf,
          cookies,
          campFg: body.campFg,
          shtmYyyy: body.shtmYyyy,
          shtmFg: body.shtmFg,
          stdNo: body.stdNo,
        }),
      );

      res.json({ success: true, grades: result.grades });
    } catch (error) {
      const statusCode = (error as { statusCode?: number })?.statusCode ?? 500;
      const message =
        (error as { message?: string })?.message ?? 'Internal server error';
      res.status(statusCode).json({ success: false, message });
    }
  }

  // 게시글 작성
  @UseGuards(AuthGuard)
  @Post('api/vl/post')
  async createPost(
    @Body() body: CreatePostDto,
    @Res() res: Response,
  ): Promise<void> {
    const result = await lastValueFrom(
      this.boardClient.send<{ success: boolean; id?: string }>(
        'board.createPost',
        {
          stdNo: body.stdNo,
          content: body.content,
        },
      ),
    );

    res.json(result);
  }

  // 게시글 좋아요
  @UseGuards(AuthGuard)
  @Post('api/vl/like')
  async likePost(
    @Body() body: { id: string },
    @Res() res: Response,
  ): Promise<void> {
    const result = await lastValueFrom(
      this.boardClient.send<{ success: boolean; likes?: number }>(
        'board.likePost',
        { id: body.id },
      ),
    );

    res.json(result);
  }

  // 게시글 목록 조회
  @UseGuards(AuthGuard)
  @Get('api/vl/post')
  async listPosts(
    @Query() query: ListPostsDto,
    @Res() res: Response,
  ): Promise<void> {
    const result = await lastValueFrom(
      this.boardClient.send<ListPostsResponseDto>('board.listPosts', query),
    );

    res.json(result);
  }

  // 게시글 삭제 (관리자 전용)
  @UseGuards(ManagementAuthGuard)
  @Delete('api/mng/post/:id')
  async deletePost(
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<void> {
    const result = await lastValueFrom(
      this.boardClient.send<{ success: boolean }>('board.deletePost', { id }),
    );

    res.json(result);
  }

  // 관리자 게시글 작성
  @UseGuards(ManagementAuthGuard)
  @Post('api/mng/post')
  async createAdminPost(
    @Body() body: CreateAdminPostDto,
    @Res() res: Response,
  ): Promise<void> {
    const result = await lastValueFrom(
      this.boardClient.send<{ success: boolean; id?: string }>(
        'board.createAdminPost',
        { content: body.content },
      ),
    );

    res.json(result);
  }

  // 관리자용 게시글 목록 조회
  @UseGuards(ManagementAuthGuard)
  @Get('api/mng/post')
  async listPostsForAdmin(
    @Query() query: ListPostsDto,
    @Res() res: Response,
  ): Promise<void> {
    const result = await lastValueFrom(
      this.boardClient.send<ListPostsResponseDto>('board.listPosts', query),
    );

    res.json(result);
  }

  // 기여자 목록 조회 (공개)
  @Get('api/contributor')
  async listContributors(): Promise<ListContributorsResponseDto> {
    return lastValueFrom(
      this.managementClient.send<ListContributorsResponseDto>(
        'management.listContributors',
        {},
      ),
    );
  }

  // 기여자 생성 (관리자 전용, admin.html에서만 호출)
  @UseGuards(ManagementAuthGuard)
  @Post('api/mng/contributor')
  @UseInterceptors(FileInterceptor('image', contributorImageMulterOptions))
  async createContributor(
    @Body() body: CreateContributorDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const imgUrl = file ? contributorImgUrl(file.filename) : null;

    const result = await lastValueFrom(
      this.managementClient.send<{
        success: boolean;
        contributor?: ContributorItem;
      }>('management.createContributor', {
        name: body.name,
        role: body.role,
        description: body.description ?? null,
        part: body.part ?? null,
        imgUrl,
      }),
    );

    if (!result.success && imgUrl) {
      await deleteContributorImageFile(imgUrl);
    }

    res.json(result);
  }

  // 기여자 수정 (관리자 전용, admin.html에서만 호출)
  @UseGuards(ManagementAuthGuard)
  @Patch('api/mng/contributor/:id')
  @UseInterceptors(FileInterceptor('image', contributorImageMulterOptions))
  async updateContributor(
    @Param('id') id: string,
    @Body() body: UpdateContributorDto & { removeImage?: string },
    @UploadedFile() file: Express.Multer.File | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const newImgUrl = file ? contributorImgUrl(file.filename) : undefined;
    const removeImage = !newImgUrl && body.removeImage === 'true';

    const payload: Record<string, unknown> = { id };
    if (body.name !== undefined) payload.name = body.name;
    if (body.role !== undefined) payload.role = body.role;
    if (body.description !== undefined) payload.description = body.description;
    if (body.part !== undefined) payload.part = body.part;
    if (newImgUrl !== undefined) {
      payload.imgUrl = newImgUrl;
    } else if (removeImage) {
      payload.removeImage = true;
    }

    const result = await lastValueFrom(
      this.managementClient.send<{
        success: boolean;
        contributor?: ContributorItem;
        previousImgUrl?: string | null;
      }>('management.updateContributor', payload),
    );

    if (result.success) {
      if (result.previousImgUrl) {
        await deleteContributorImageFile(result.previousImgUrl);
      }
    } else if (newImgUrl) {
      // DB 업데이트 실패 시 새로 저장한 파일 정리
      await deleteContributorImageFile(newImgUrl);
    }

    res.json({ success: result.success, contributor: result.contributor });
  }

  // 기여자 삭제 (관리자 전용, admin.html에서만 호출)
  @UseGuards(ManagementAuthGuard)
  @Delete('api/mng/contributor/:id')
  async deleteContributor(
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<void> {
    const result = await lastValueFrom(
      this.managementClient.send<{ success: boolean; imgUrl?: string | null }>(
        'management.deleteContributor',
        { id },
      ),
    );

    if (result.success) {
      await deleteContributorImageFile(result.imgUrl);
    }

    res.json({ success: result.success });
  }

  // 로그인 티켓 쿠키 옵션. 운영(HTTPS)에서는 COOKIE_SECURE=true로 HTTPS 전송만 허용
  private loginTicketCookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.COOKIE_SECURE === 'true',
    };
  }

  // samlRequest, samlResponse, csrf, 로그인 티켓(lt)을 제외한 쿠키 추출
  private extractSchoolCookies(cookies: Record<string, string>): string[] {
    const excludeNames = [
      'samlRequest',
      'samlResponse',
      'csrf',
      LOGIN_TICKET_COOKIE,
    ];
    return Object.entries(cookies)
      .filter(([name]) => !excludeNames.includes(name))
      .map(([name, value]) => `${name}=${value}`);
  }

  // 학교 쿠키를 우리 도메인으로 재설정
  private setSchoolCookies(res: Response, cookies: string[]): void {
    cookies.forEach((cookieStr) => {
      // "JSESSIONID=abc123; Path=/; HttpOnly" 형태에서 name=value만 추출
      const parts = cookieStr.split(';')[0];
      const [name, value] = parts.split('=');
      if (name && value) {
        res.cookie(name.trim(), value.trim(), { httpOnly: true });
      }
    });
  }
}
