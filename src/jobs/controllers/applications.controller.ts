import { Body, Controller, Get, Headers, Param, Patch, Post, Query, UnauthorizedException } from '@nestjs/common';
import { JobsService } from '../jobs.service';
import { getMeuredContext } from '../jobs.types';
import { ApplyJobDto } from '../dto/apply-job.dto';

@Controller('job-posts/:jobPostId/applications')
export class ApplicationsController {
  constructor(private readonly jobsService: JobsService) {}

  @Get()
  received(
    @Headers() headers: Record<string, string | undefined>,
    @Param('jobPostId') jobPostId: string,
    @Query('page') page?: string,
  ) {
    const current = Math.max(1, Math.min(parseInt(page ?? '1', 10) || 1, 100000));
    return this.jobsService.received(this.context(headers), jobPostId, current);
  }

  @Patch('me')
  edit(
    @Headers() headers: Record<string, string | undefined>,
    @Param('jobPostId') jobPostId: string,
    @Body() dto: ApplyJobDto,
  ) {
    return this.jobsService.editLetter(this.context(headers), jobPostId, dto);
  }

  @Get('me')
  myApplication(
    @Headers() headers: Record<string, string | undefined>,
    @Param('jobPostId') jobPostId: string,
  ) {
    return this.jobsService.getMyApplication(this.context(headers), jobPostId);
  }

  @Post('me')
  apply(
    @Headers() headers: Record<string, string | undefined>,
    @Param('jobPostId') jobPostId: string,
    @Body() dto: ApplyJobDto,
  ) {
    return this.jobsService.applyToJob(this.context(headers), jobPostId, dto);
  }

  private context(headers: Record<string, string | undefined>) {
    try {
      const context = getMeuredContext(headers);
      if (context.activeProduct !== 'MEURED') throw new Error('Acceso MeuRed requerido');
      return context;
    } catch {
      throw new UnauthorizedException('Contexto MeuRed requerido');
    }
  }
}

