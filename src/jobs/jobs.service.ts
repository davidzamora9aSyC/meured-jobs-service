import { Prisma } from '@prisma/client';
import { CatalogDto, normalizeSearch } from './dto/catalog.dto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MeuredContext } from './jobs.types';
import { CreateJobPostDto } from './dto/create-job-post.dto';
import { ApplyJobDto } from './dto/apply-job.dto';
import { RabbitPublisher } from '../rabbitmq/rabbitmq.publisher';

@Injectable()
export class JobsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly publisher: RabbitPublisher,
  ) {}

  private viewer(authUserId: string) {
    return {
      bookmarks: { where: { authUserId }, select: { id: true } },
      applications: { where: { applicantAuthUserId: authUserId }, select: { status: true, createdAt: true } },
    };
  }

  async catalog({ authUserId }: MeuredContext, filters: CatalogDto) {
    const pageSize = 12;
    const where: Prisma.MeuredJobPostWhereInput = {
      status: 'PUBLISHED',
      ...(filters.scope === 'network' && { sourceUrl: null }),
      ...(filters.scope === 'saved' && { bookmarks: { some: { authUserId } } }),
      ...(filters.scope === 'applied' && { applications: { some: { applicantAuthUserId: authUserId } } }),
      city: filters.city || undefined,
      specialty: filters.specialty || undefined,
      ...(filters.q?.trim() && {
        AND: normalizeSearch(filters.q).split(/\s+/).slice(0, 12).map((term) => ({
          searchKey: { contains: term.replace(/[\\%_]/g, '\\$&') },
        })),
      }),
    };
    const table = this.prisma.meuredJobPost;
    const [items, total, cities, specialties] = await this.prisma.$transaction([
      table.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: ((filters.page ?? 1) - 1) * pageSize,
        take: pageSize,
        select: {
          id: true, title: true, organization: true, city: true, specialty: true, sourceUrl: true, createdAt: true, sourceFetchedAt: true,
          salary: true, ...this.viewer(authUserId),
        },
      }),
      table.count({ where }),
      table.groupBy({ by: ['city'], where: { status: 'PUBLISHED', city: { not: null } }, orderBy: { city: 'asc' } }),
      table.groupBy({ by: ['specialty'], where: { status: 'PUBLISHED', specialty: { not: null } }, orderBy: { specialty: 'asc' } }),
    ]);
    return { items, total, pageSize, cities: cities.map(row => row.city).filter(Boolean), specialties: specialties.map(row => row.specialty).filter(Boolean) };
  }

  listJobPosts(_context: MeuredContext, params: { take: number }) {
    return this.prisma.meuredJobPost.findMany({
      where: { status: 'PUBLISHED' },
      orderBy: { createdAt: 'desc' },
      take: params.take,
      omit: { searchKey: true },
    });
  }

  async getJobPost(context: MeuredContext, id: string) {
    const viewer = this.viewer(context.authUserId);
    const post = await this.prisma.meuredJobPost.findUnique({
      where: { id },
      include: {
        bookmarks: viewer.bookmarks,
        applications: { ...viewer.applications, select: { ...viewer.applications.select, coverLetter: true } },
      },
      omit: { searchKey: true },
    });
    if (!post || post.status !== 'PUBLISHED') throw new NotFoundException('Vacante no encontrada');
    return post;
  }

  async createJobPost(context: MeuredContext, dto: CreateJobPostDto) {
    if (dto.entityId != null && (
      !['ENTITY_ADMIN', 'MEDICAL_ENTITY'].includes(context.activeProductRole) ||
      !context.productSubjectId || context.productSubjectId !== dto.entityId
    )) throw new ForbiddenException('La entidad no corresponde a la cuenta activa.');
    const title = dto.title.trim();
    const description = dto.description.trim();
    if (!title || !description) throw new BadRequestException('title/description requeridos');
    const post = await this.prisma.meuredJobPost.create({
      omit: { searchKey: true },
      data: {
        createdByAuthUserId: context.authUserId,
        entityId: dto.entityId ?? null,
        title,
        description,
        searchKey: normalizeSearch(title + ' ' + description),
        status: 'PUBLISHED',
      },
    });

    await this.publisher.publish('meured.jobs.job-post.created', {
      actorAuthUserId: context.authUserId,
      objectType: 'jobPost',
      objectId: post.id,
      payload: { jobPostId: post.id, entityId: post.entityId, title: post.title },
      occurredAt: post.createdAt.toISOString(),
    });
    return post;
  }

  async applyToJob(context: MeuredContext, jobPostId: string, dto: ApplyJobDto) {
    const job = await this.prisma.meuredJobPost.findUnique({ where: { id: jobPostId } });
    if (!job || job.status !== 'PUBLISHED') throw new NotFoundException('Vacante no encontrada');
    if (job.sourceUrl) throw new BadRequestException('Postúlate desde el sitio de origen.');
    if (job.createdByAuthUserId === context.authUserId ||
      !['DOCTOR', 'STUDENT', 'RESEARCHER'].includes(context.activeProductRole)) {
      throw new ForbiddenException('Esta cuenta no puede postularse a la vacante.');
    }
    const application = await this.prisma.meuredJobApplication.create({
      data: {
        jobPostId,
        applicantAuthUserId: context.authUserId,
        coverLetter: dto.coverLetter?.trim() || null,
        status: 'SUBMITTED',
      },
    }).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Ya hay una postulación para esta cuenta.');
      }
      throw error;
    });

    await this.publisher.publish('meured.jobs.application.submitted', {
      actorAuthUserId: context.authUserId,
      objectType: 'jobApplication',
      objectId: application.id,
      payload: { jobPostId, status: application.status },
      occurredAt: application.createdAt.toISOString(),
    });
    return { ok: true, application };
  }

  async received(context: MeuredContext, jobPostId: string, page: number) {
    const job = await this.ensureOwner(context, jobPostId);
    if (!['PUBLISHED', 'CLOSED'].includes(job.status)) throw new NotFoundException('Vacante no encontrada');
    const rows = await this.prisma.meuredJobApplication.findMany({
      where: { jobPostId, status: { not: 'WITHDRAWN' } },
      select: { id: true, applicantAuthUserId: true, createdAt: true, coverLetter: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: (page - 1) * 10,
      take: 11,
    });
    return { items: rows.slice(0, 10), hasMore: rows.length > 10 };
  }

  async editLetter(context: MeuredContext, jobPostId: string, dto: ApplyJobDto) {
    const result = await this.prisma.meuredJobApplication.updateMany({
      where: {
        jobPostId,
        applicantAuthUserId: context.authUserId,
        status: 'SUBMITTED',
        jobPost: { status: 'PUBLISHED', sourceUrl: null },
      },
      data: { coverLetter: dto.coverLetter?.trim() || null },
    });
    if (!result.count) throw new ConflictException('No es posible editar esta postulación.');
    return { ok: true, application: await this.getMyApplication(context, jobPostId) };
  }

  getMyApplication(context: MeuredContext, jobPostId: string) {
    return this.prisma.meuredJobApplication.findUnique({
      where: { jobPostId_applicantAuthUserId: { jobPostId, applicantAuthUserId: context.authUserId } },
    });
  }

  listMyBookmarks(context: MeuredContext) {
    return this.prisma.meuredJobBookmark.findMany({
      where: { authUserId: context.authUserId, jobPost: { status: 'PUBLISHED' } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async bookmark(context: MeuredContext, jobPostId: string) {
    const job = await this.prisma.meuredJobPost.findUnique({ where: { id: jobPostId, status: 'PUBLISHED' }, select: { id: true } });
    if (!job) throw new NotFoundException('Vacante no encontrada');
    const bookmark = await this.prisma.meuredJobBookmark.upsert({
      where: { authUserId_jobPostId: { authUserId: context.authUserId, jobPostId } },
      create: { authUserId: context.authUserId, jobPostId },
      update: {},
    });

    await this.publisher.publish('meured.jobs.bookmark.created', {
      actorAuthUserId: context.authUserId,
      objectType: 'jobBookmark',
      objectId: bookmark.id,
      payload: { jobPostId },
      occurredAt: bookmark.createdAt.toISOString(),
    });
    return { ok: true, bookmark };
  }

  async unbookmark(context: MeuredContext, jobPostId: string) {
    const existing = await this.prisma.meuredJobBookmark.findUnique({
      where: { authUserId_jobPostId: { authUserId: context.authUserId, jobPostId } },
      select: { id: true },
    });
    if (!existing) return { ok: true };
    await this.prisma.meuredJobBookmark.deleteMany({ where: { authUserId: context.authUserId, jobPostId } });

    await this.publisher.publish('meured.jobs.bookmark.deleted', {
      actorAuthUserId: context.authUserId,
      objectType: 'jobBookmark',
      objectId: existing?.id ?? jobPostId,
      payload: { jobPostId },
      occurredAt: new Date().toISOString(),
    });
    return { ok: true };
  }

  async ensureOwner(context: MeuredContext, jobPostId: string) {
    const job = await this.prisma.meuredJobPost.findUnique({ where: { id: jobPostId } });
    if (!job) throw new NotFoundException('Vacante no encontrada');
    if (job.createdByAuthUserId !== context.authUserId) throw new ForbiddenException('No autorizado');
    return job;
  }
}
