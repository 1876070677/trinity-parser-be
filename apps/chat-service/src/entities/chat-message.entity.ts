import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  Index,
} from 'typeorm';

@Entity('chat_message')
@Index(['createdAt', 'id'])
export class ChatMessage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // 서버 내부용 익명 식별자 (제재/신고 처리용). 클라이언트에 절대 내보내지 않음
  @Column({ type: 'varchar', length: 64, nullable: false })
  @Index()
  uid: string;

  // 화면 표시용 ID (uid + 날짜로 매일 바뀜)
  @Column({ type: 'varchar', length: 16, nullable: false })
  displayId: string;

  @Column({ type: 'varchar', length: 500, nullable: false })
  content: string;

  @CreateDateColumn({ nullable: false })
  createdAt: Date;
}
