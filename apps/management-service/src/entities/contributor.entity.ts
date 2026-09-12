import { Entity, Column, PrimaryGeneratedColumn } from 'typeorm';
import { ContributorRole } from '@libs/dto';

@Entity('contributor')
export class Contributor {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 100, nullable: false })
  name: string;

  @Column({ type: 'enum', enum: ContributorRole, nullable: false })
  role: ContributorRole;

  @Column({ type: 'varchar', length: 500, nullable: true })
  description: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  part: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  imgUrl: string | null;
}
