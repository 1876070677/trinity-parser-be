import { Controller, OnModuleInit } from '@nestjs/common';
import { EventPattern, MessagePattern, Payload } from '@nestjs/microservices';
import { Kafka } from 'kafkajs';
import { ContributorItem, ListContributorsResponseDto } from '@libs/dto';
import {
  ManagementServiceService,
  CreateContributorPayload,
  UpdateContributorPayload,
} from './management-service.service';

@Controller()
export class ManagementServiceController implements OnModuleInit {
  private readonly topics = [
    'management.loginSuccess',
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

  constructor(
    private readonly managementServiceService: ManagementServiceService,
  ) {}

  async onModuleInit() {
    const kafka = new Kafka({
      clientId: 'management-service-admin',
      brokers: (process.env.KAFKA_BROKER ?? 'localhost:9092').split(','),
    });
    const admin = kafka.admin();
    await admin.connect();

    const createdTopics: string[] = [];
    for (const topic of this.topics) {
      try {
        const created = await admin.createTopics({
          topics: [{ topic, numPartitions: 1, replicationFactor: 3 }],
        });
        if (created) {
          createdTopics.push(topic);
        } else {
          console.log(`토픽 이미 존재: ${topic}`);
        }
      } catch (error) {
        console.log(`토픽 생성 실패 ${topic}:`, error);
      }
    }
    if (createdTopics.length > 0) {
      console.log(`Created topics: ${createdTopics.join(', ')}`);
    }
    await admin.disconnect();
  }

  // 로그인 성공 이벤트 수신 (fire-and-forget)
  @EventPattern('management.loginSuccess')
  async handleLoginSuccess() {
    await this.managementServiceService.incrementLoginCount();
  }

  // 로그인 카운트 조회 (request-response)
  @MessagePattern('management.getLoginCount')
  async getLoginCount() {
    const count = await this.managementServiceService.getLoginCount();
    return { count };
  }

  // 관리자 로그인
  @MessagePattern('management.login')
  async mngLogin(data: {
    id: string;
    password: string;
  }): Promise<{ success: boolean; sessionId?: string; message?: string }> {
    return await this.managementServiceService.login(data.id, data.password);
  }

  // 관리자 로그아웃
  @MessagePattern('management.logout')
  async mngLogout(data: { sessionId: string }): Promise<{ success: boolean }> {
    return await this.managementServiceService.logout(data.sessionId);
  }

  // 세션 검증
  @MessagePattern('management.validateSession')
  async mngValidateSession(data: {
    sessionId: string;
  }): Promise<{ valid: boolean }> {
    const valid = await this.managementServiceService.validateSession(
      data.sessionId,
    );
    return { valid };
  }

  // shtm, yyyy 조회
  @MessagePattern('management.getShtmYyyy')
  async getShtmYyyy(): Promise<{ shtm: string | null; yyyy: string | null }> {
    return await this.managementServiceService.getShtmYyyy();
  }

  // shtm, yyyy 설정
  @MessagePattern('management.setShtmYyyy')
  async setShtmYyyy(data: {
    shtm: string;
    yyyy: string;
  }): Promise<{ success: boolean }> {
    return await this.managementServiceService.setShtmYyyy(
      data.shtm,
      data.yyyy,
    );
  }

  // 기여자 목록 조회
  @MessagePattern('management.listContributors')
  async listContributors(): Promise<ListContributorsResponseDto> {
    return this.managementServiceService.listContributors();
  }

  // 기여자 생성 (관리자 전용)
  @MessagePattern('management.createContributor')
  async createContributor(
    @Payload() data: CreateContributorPayload,
  ): Promise<{ success: boolean; contributor?: ContributorItem }> {
    return this.managementServiceService.createContributor(data);
  }

  // 기여자 수정 (관리자 전용)
  @MessagePattern('management.updateContributor')
  async updateContributor(
    @Payload() data: UpdateContributorPayload & { id: string },
  ): Promise<{
    success: boolean;
    contributor?: ContributorItem;
    previousImgUrl?: string | null;
  }> {
    const { id, ...rest } = data;
    return this.managementServiceService.updateContributor(id, rest);
  }

  // 기여자 삭제 (관리자 전용)
  @MessagePattern('management.deleteContributor')
  async deleteContributor(
    @Payload() data: { id: string },
  ): Promise<{ success: boolean; imgUrl?: string | null }> {
    return this.managementServiceService.deleteContributor(data.id);
  }
}
