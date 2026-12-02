import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CreateCategoryDto } from './dto/create-category.dto';
import { UpdateCategoryDto } from './dto/update-category.dto';

@Injectable()
export class CategoryService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll() {
    return this.prisma.category.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
  }

  async findTree() {
    const categories = await this.findAll();

    type CategoryNode = (typeof categories)[number] & {
      children: CategoryNode[];
    };

    const nodes = new Map<string, CategoryNode>();

    for (const category of categories) {
      nodes.set(category.id, {
        ...category,
        children: [],
      });
    }

    const roots: CategoryNode[] = [];

    for (const node of nodes.values()) {
      if (node.parentId) {
        const parent = nodes.get(node.parentId);

        if (parent) {
          parent.children.push(node);
        } else {
          roots.push(node);
        }
      } else {
        roots.push(node);
      }
    }

    return roots;
  }

  async findOne(id: string) {
    const category = await this.prisma.category.findUnique({
      where: { id },
    });

    if (!category) {
      throw new NotFoundException(`Category ${id} not found`);
    }

    return category;
  }

  async create(dto: CreateCategoryDto) {
    if (dto.parentId) {
      await this.findOne(dto.parentId);
    }

    try {
      return await this.prisma.category.create({
        data: {
          name: dto.name,
          slug: dto.slug,
          parentId: dto.parentId ?? null,
          sortOrder: dto.sortOrder ?? 0,
          isActive: dto.isActive ?? true,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Category slug already exists');
      }

      throw error;
    }
  }

  async update(id: string, dto: UpdateCategoryDto) {
    await this.findOne(id);

    if (dto.parentId) {
      if (dto.parentId === id) {
        throw new ConflictException('A category cannot be its own parent');
      }

      await this.findOne(dto.parentId);

      const descendants = await this.prisma.category.findMany({
        select: { id: true, parentId: true },
      });

      const childrenMap = new Map<string, string[]>();

      for (const category of descendants) {
        if (category.parentId) {
          const children = childrenMap.get(category.parentId) ?? [];
          children.push(category.id);
          childrenMap.set(category.parentId, children);
        }
      }

      const visited = new Set<string>();
      const stack = [id];

      while (stack.length > 0) {
        const currentId = stack.pop()!;

        if (visited.has(currentId)) {
          continue;
        }

        visited.add(currentId);

        if (currentId === dto.parentId) {
          throw new ConflictException(
            'A category cannot be moved under its own descendant',
          );
        }

        stack.push(...(childrenMap.get(currentId) ?? []));
      }
    }

    try {
      return await this.prisma.category.update({
        where: { id },
        data: {
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.slug !== undefined && { slug: dto.slug }),
          ...(dto.parentId !== undefined && { parentId: dto.parentId }),
          ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
          ...(dto.isActive !== undefined && { isActive: dto.isActive }),
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Category slug already exists');
      }

      throw error;
    }
  }

  async remove(id: string) {
    await this.findOne(id);

    const [childCount, productCount] = await Promise.all([
      this.prisma.category.count({
        where: { parentId: id },
      }),
      this.prisma.product.count({
        where: { categoryId: id },
      }),
    ]);

    if (childCount > 0) {
      throw new ConflictException(
        'Cannot delete a category that has child categories',
      );
    }

    if (productCount > 0) {
      throw new ConflictException(
        'Cannot delete a category that has products',
      );
    }

    await this.prisma.category.delete({
      where: { id },
    });

    return { message: 'Category deleted successfully' };
  }
}
